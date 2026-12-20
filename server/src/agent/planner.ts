import type { LlmClient, LlmOutput, LlmUsage, LlmValidationIssue } from '../llm/types.js'
import type { LlmCallContext } from '../llm/types.js'
import { type Plan, planJsonSchema, planSchema } from './types.js'
import { type PlanIssue, type ValidationEnv, validatePlan } from './planValidator.js'
import { PLANNER_SYSTEM, SYSTEM_WRAP } from './prompt.js'
import { renderAction } from './schemaRender.js'
import type { Registry } from '../registry/registry.js'

export const MAX_PROMPT_BYTES = 16 * 1024

export interface PlannerInput {
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  /** Candidate action ids, best first. Their schemas go into the prompt. */
  shortlist: readonly string[]
  contextText: string
  today: string
  env: Omit<ValidationEnv, 'registry' | 'shortlist'>
  requestId: string
  maxTokens: number
  timeoutMs: number
  signal?: AbortSignal
}
export interface PlannerResult {
  plan: Plan
  usage: LlmUsage
  calls: number
  latencyMs: number
  costUsd: number
  promptBytes: number
  /** Ids dropped to stay in the prompt size cap. */
  dropped: string[]
}

/** Turns a model output into a plan. Text is an answer. Returns issues instead of throwing. */
export function parsePlanOutput(o: LlmOutput): { plan?: Plan; issues: LlmValidationIssue[] } {
  if (o.kind === 'text') {
    return o.text.trim() ? { plan: { kind: 'answer', text: o.text.trim() }, issues: [] } : { issues: [{ code: 'empty_answer' }] }
  }
  if (o.kind !== 'json') return { issues: [{ code: 'not_json' }] }
  const parsed = planSchema.safeParse(o.value)
  if (!parsed.success) return { issues: parsed.error.issues.map((i) => ({ code: `schema_${i.code}`, path: i.path.join('.') })) }
  return { plan: parsed.data as Plan, issues: [] }
}

export function createPlanner(deps: { llm: LlmClient; registry: Registry }) {
  const { llm, registry } = deps

  return {
    /** One model call. The shared validator drives the bounded repair inside the LLM layer. */
    async plan(input: PlannerInput, call: LlmCallContext): Promise<PlannerResult> {
      const shortlist = new Set(input.shortlist)
      const dropped: string[] = []
      const rendered = input.shortlist.map((id) => ({ id, text: registry.get(id) ? renderAction(registry.get(id)!.description) : '' })).filter((r) => r.text)
      const fixed = Buffer.byteLength(PLANNER_SYSTEM) + Buffer.byteLength(input.contextText) + input.history.reduce((n, m) => n + Buffer.byteLength(m.content), 0)
      while (rendered.length > 1 && fixed + rendered.reduce((n, r) => n + Buffer.byteLength(r.text), 0) > MAX_PROMPT_BYTES) {
        dropped.push((rendered.pop() as { id: string }).id)
      }
      for (const d of dropped) shortlist.delete(d)
      const actions = SYSTEM_WRAP.actions(rendered.map((r) => r.text).join('\n'))
      const context = SYSTEM_WRAP.context(input.today, input.contextText)
      const promptBytes = fixed + Buffer.byteLength(actions)

      let issuesSeen: PlanIssue[] = []
      const validate = (o: LlmOutput): LlmValidationIssue[] | null => {
        const p = parsePlanOutput(o)
        if (!p.plan) return p.issues
        issuesSeen = validatePlan(p.plan, { ...input.env, registry, shortlist })
        return issuesSeen.length ? issuesSeen.map((i) => ({ code: i.code, path: i.path })) : null
      }
      const res = await llm.complete(
        {
          system: [
            { text: PLANNER_SYSTEM, cache: true },
            { text: `${actions}\n${context}` },
          ],
          messages: input.history.map((m) => ({ role: m.role, content: m.content.slice(0, 1000) })),
          schema: { name: 'plan', jsonSchema: planJsonSchema },
          maxTokens: input.maxTokens,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
          requestId: input.requestId,
          purpose: 'plan',
          validate,
        },
        call,
      )
      const plan = parsePlanOutput(res.output).plan as Plan
      return { plan, usage: res.usage, calls: res.calls, latencyMs: res.latencyMs, costUsd: res.costUsd, promptBytes, dropped }
    },
  }
}
export type Planner = ReturnType<typeof createPlanner>

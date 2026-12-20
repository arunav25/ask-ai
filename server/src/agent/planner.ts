import type { LlmClient, LlmOutput, LlmUsage, LlmValidationIssue } from '../llm/types.js'
import type { LlmCallContext } from '../llm/types.js'
import { type Plan, planJsonSchema, planSchema } from './types.js'
import { type PlanIssue, type ValidationEnv, validatePlan } from './planValidator.js'
import { FAN_OUT_PROMPT, fanOutOffered } from './derived.js'
import { REMINDERS_PROMPT, remindersOffered } from './derivedReminders.js'
import { PLANNER_SYSTEM, STUB_NOTE, SYSTEM_WRAP } from './prompt.js'
import type { Catalog } from './improved/catalogCache.js'
import { unsafeStubs } from './improved/stubSafety.js'
import type { Tiering } from './improved/tiers.js'
import { untrusted } from './untrusted.js'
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
  /** Selective schema loading. Full schemas for `tiers.full`, one-line stubs for `tiers.stub`. */
  tiers?: Tiering
  catalog?: Catalog
  /** Next widening tranche. Added when a repair is needed because an action was unlisted. */
  moreIds?: readonly string[]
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
  tierCounts: { full: number; stub: number }
  /** Estimated input tokens: prompt bytes / 4, the same rule as the mock provider. */
  promptTokensEst: number
  /** Set when a repair call re-sent the prompt with more actions. */
  widenedOnRepair: boolean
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
      if (input.tiers && input.catalog) return planTiered(input, call, input.tiers, input.catalog)
      const shortlist = new Set(input.shortlist)
      const dropped: string[] = []
      const rendered = input.shortlist.map((id) => ({ id, text: registry.get(id) ? renderAction(registry.get(id)!.description) : '' })).filter((r) => r.text)
      const fixed = Buffer.byteLength(PLANNER_SYSTEM) + Buffer.byteLength(input.contextText) + historyMessages(input.history).reduce((n, m) => n + Buffer.byteLength(m.content), 0)
      while (rendered.length > 1 && fixed + rendered.reduce((n, r) => n + Buffer.byteLength(r.text), 0) > MAX_PROMPT_BYTES) {
        dropped.push((rendered.pop() as { id: string }).id)
      }
      for (const d of dropped) shortlist.delete(d)
      const actions = SYSTEM_WRAP.actions([...rendered.map((r) => r.text), ...(fanOutOffered(shortlist) ? [FAN_OUT_PROMPT] : []), ...(remindersOffered(shortlist) ? [REMINDERS_PROMPT] : [])].join('\n'))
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
          messages: historyMessages(input.history),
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
      return { plan, usage: res.usage, calls: res.calls, latencyMs: res.latencyMs, costUsd: res.costUsd, promptBytes, dropped, tierCounts: { full: rendered.length, stub: 0 }, promptTokensEst: Math.ceil(promptBytes / 4), widenedOnRepair: false }
    },
  }

  async function planTiered(input: PlannerInput, call: LlmCallContext, tiers: Tiering, catalog: Catalog): Promise<PlannerResult> {
    const systemText = `${PLANNER_SYSTEM}\n${STUB_NOTE}`
    const fixed = Buffer.byteLength(systemText) + Buffer.byteLength(input.contextText) + historyMessages(input.history).reduce((n, m) => n + Buffer.byteLength(m.content), 0)
    /** Over the cap: stubs go first from the tail, then the lowest ranked full schema. */
    const layout = (fullIds: readonly string[], stubIds: readonly string[]) => {
      const full = fullIds.filter((id) => catalog.entries.has(id))
      const stub = stubIds.filter((id) => catalog.entries.has(id) && !full.includes(id))
      const dropped: string[] = []
      const size = () => fixed + (fanOutOffered([...full, ...stub]) ? Buffer.byteLength(FAN_OUT_PROMPT) : 0) + (remindersOffered([...full, ...stub]) ? Buffer.byteLength(REMINDERS_PROMPT) : 0) + full.reduce((n, id) => n + (catalog.entries.get(id)?.fullBytes ?? 0), 0) + stub.reduce((n, id) => n + (catalog.entries.get(id)?.stubBytes ?? 0), 0)
      while (stub.length && size() > MAX_PROMPT_BYTES) dropped.push(stub.pop() as string)
      while (full.length > 1 && size() > MAX_PROMPT_BYTES) dropped.push(full.pop() as string)
      const text = (ids: readonly string[], key: 'fullText' | 'stubText') => ids.map((id) => catalog.entries.get(id)?.[key] ?? '').join('\n')
      const derived = (fanOutOffered([...full, ...stub]) ? `\n${FAN_OUT_PROMPT}` : '') + (remindersOffered([...full, ...stub]) ? `\n${REMINDERS_PROMPT}` : '')
      const actions = SYSTEM_WRAP.actions(text(full, 'fullText') + derived) + (stub.length ? `\n${SYSTEM_WRAP.stubs(text(stub, 'stubText'))}` : '')
      return { full, stub, dropped, actions, bytes: size() }
    }
    const context = SYSTEM_WRAP.context(input.today, input.contextText)
    const blocks = () => [{ text: systemText, cache: true }, { text: `${cur.actions}\n${context}` }]
    let cur = layout(tiers.full, tiers.stub)
    const firstBytes = cur.bytes
    const allDropped = [...cur.dropped]
    let widenedOnRepair = false
    let stubUsed: string[] = []
    const validate = (o: LlmOutput): LlmValidationIssue[] | null => {
      const p = parsePlanOutput(o)
      if (!p.plan) return p.issues
      const listed = new Set([...cur.full, ...cur.stub])
      const issues = validatePlan(p.plan, { ...input.env, registry, shortlist: listed })
      const named = [...new Set((p.plan.steps ?? []).map((s) => s.actionId).filter((id) => cur.stub.includes(id)))]
      const unsafe = unsafeStubs(p.plan, cur.stub, catalog)
      // Any issue earns the correction round full schemas for every stub the plan names.
      stubUsed = issues.length ? named : unsafe
      const out: LlmValidationIssue[] = issues.map((i) => ({ code: i.code, path: i.path }))
      // A stub hides optional arguments and returns. A read-only stub with its required args given and no consumer is used as is.
      // Any other stub earns one correction round with the full schema.
      if (unsafe.length) out.push({ code: 'stub_action' })
      return out.length ? out : null
    }
    const onRepair = (issues: LlmValidationIssue[]) => {
      const unlisted = issues.some((i) => i.code === 'not_shortlisted' || i.code === 'unknown_action')
      const more = unlisted ? [...(input.moreIds ?? [])] : []
      if (!stubUsed.length && !more.length) return undefined
      const promoted = [...cur.full, ...stubUsed, ...more]
      cur = layout(promoted, cur.stub.filter((id) => !promoted.includes(id)))
      allDropped.push(...cur.dropped)
      widenedOnRepair = true
      return blocks()
    }
    const res = await llm.complete(
      {
        system: blocks(),
        messages: historyMessages(input.history),
        schema: { name: 'plan', jsonSchema: planJsonSchema },
        maxTokens: input.maxTokens,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        requestId: input.requestId,
        purpose: 'plan',
        validate,
        onRepair,
      },
      call,
    )
    const plan = parsePlanOutput(res.output).plan as Plan
    return { plan, usage: res.usage, calls: res.calls, latencyMs: res.latencyMs, costUsd: res.costUsd, promptBytes: firstBytes, dropped: allDropped, tierCounts: { full: cur.full.length, stub: cur.stub.length }, promptTokensEst: Math.ceil(firstBytes / 4), widenedOnRepair }
  }

}
/** Assistant messages quote record names, so they are data. User messages are the user's own words. */
export function historyMessages(history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history.map((m) => ({ role: m.role, content: m.role === 'assistant' ? untrusted(m.content, { maxChars: 1000 }) : m.content.slice(0, 1000) }))
}
export type Planner = ReturnType<typeof createPlanner>

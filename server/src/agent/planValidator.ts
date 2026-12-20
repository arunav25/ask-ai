import type { Registry } from '../registry/registry.js'
import type { JsonSchema } from '../registry/validate.js'
import type { Effect } from '../registry/types.js'
import { FAN_OUT_ID, fanOutInput, fanOutOffered } from './derived.js'
import { REMINDERS_ID, remindersInput, remindersOffered } from './derivedReminders.js'
import type { Plan, PlanStep } from './types.js'

export type PlanIssueCode =
  | 'unknown_action'
  | 'not_shortlisted'
  | 'duplicate_step'
  | 'cycle'
  | 'self_dependency'
  | 'missing_dependency'
  | 'ref_syntax'
  | 'ref_unknown_step'
  | 'ref_not_in_depends_on'
  | 'ref_path_unknown'
  | 'ref_type_mismatch'
  | 'args_invalid'
  | 'foreign_id'
  | 'too_many_steps'
  | 'steps_forbidden'
  | 'empty_plan'
  | 'missing_text'
  | 'missing_question'
  | 'unexpected_field'
  | 'fanout_ref_invalid'

/** Codes and paths only. Never user values, so it is safe to send back to the model. */
export interface PlanIssue {
  code: PlanIssueCode
  path: string
  stepId?: string
}

export interface ValidationEnv {
  registry: Registry
  shortlist: ReadonlySet<string>
  /** Ids this conversation has seen or the user typed. A literal id outside it is rejected. */
  knownIds: ReadonlySet<string>
  maxSteps: number
  noCandidates: boolean
}

/** Fail closed: exactly read, or exactly write. Anything else needs confirmation (a later task). */
export const effectAllowed = (effects: readonly Effect[]): boolean => effects.length === 1 && (effects[0] === 'read' || effects[0] === 'write')

export interface RefPath {
  stepId: string
  segments: Array<{ key: string; one: boolean }>
}
const REF_RE = /^([A-Za-z][A-Za-z0-9_]*)((?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\])?)+)$/

export function parseRef(ref: string): RefPath | undefined {
  const m = REF_RE.exec(ref)
  if (!m) return undefined
  const segments = (m[2] as string)
    .slice(1)
    .split('.')
    .map((s) => ({ key: s.replace(/\[\]$/, ''), one: s.endsWith('[]') }))
  return { stepId: m[1] as string, segments }
}

export const isRef = (v: unknown): v is { $ref: string } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { $ref?: unknown }).$ref === 'string'

const nonNull = (n: JsonSchema): JsonSchema => {
  const any = (n.anyOf ?? n.oneOf) as JsonSchema[] | undefined
  if (!any) return n
  return any.find((m) => m.type !== 'null') ?? n
}

/** Follows a ref path through an output JSON schema. Undefined when the path does not exist. */
export function schemaAtPath(schema: JsonSchema, segments: RefPath['segments']): JsonSchema | undefined {
  let node = nonNull(schema)
  for (const seg of segments) {
    const props = node.properties as Record<string, JsonSchema> | undefined
    const next = props?.[seg.key]
    if (!next) return undefined
    node = nonNull(next)
    if (seg.one) {
      if (node.type !== 'array' || !node.items) return undefined
      node = nonNull(node.items as JsonSchema)
    }
  }
  return node
}

/** Reads a ref path from a handler output. `[]` takes the only element. Returns the elements found for `[]`. */
export function readRef(output: unknown, segments: RefPath['segments']): { found: true; value: unknown } | { found: false; count: number } {
  let v: unknown = output
  for (const seg of segments) {
    if (typeof v !== 'object' || v === null) return { found: false, count: 0 }
    v = (v as Record<string, unknown>)[seg.key]
    if (seg.one) {
      if (!Array.isArray(v)) return { found: false, count: 0 }
      if (v.length !== 1) return { found: false, count: v.length }
      v = v[0]
    }
  }
  return { found: true, value: v }
}

const PLACEHOLDER: Record<string, unknown> = { string: 'x', number: 0, integer: 0, boolean: true }

interface Collected {
  pointer: Array<string | number>
  ref: string
}
function collectRefs(v: unknown, pointer: Array<string | number>, out: Collected[]): void {
  if (isRef(v)) out.push({ pointer, ref: v.$ref })
  else if (Array.isArray(v)) v.forEach((x, i) => collectRefs(x, [...pointer, i], out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) collectRefs(x, [...pointer, k], out)
}
function setAt(root: Record<string, unknown>, pointer: Array<string | number>, value: unknown): void {
  let cur: unknown = root
  for (const p of pointer.slice(0, -1)) cur = (cur as Record<string | number, unknown>)[p]
  ;(cur as Record<string | number, unknown>)[pointer[pointer.length - 1] as string | number] = value
}
const clone = <T>(v: T): T => structuredClone(v)

/** Every ref in the args of a step, with the producing step id. */
export function refsOf(step: PlanStep): Collected[] {
  const out: Collected[] = []
  collectRefs(step.args, [], out)
  return out
}

/** Pure check that runs before any handler. Returns an empty list when the plan is safe to run. */
export function validatePlan(plan: Plan, env: ValidationEnv): PlanIssue[] {
  const issues: PlanIssue[] = []
  const add = (code: PlanIssueCode, path: string, stepId?: string) => issues.push({ code, path, ...(stepId ? { stepId } : {}) })

  if (plan.kind === 'answer' || plan.kind === 'unsupported') {
    if (!plan.text?.trim()) add('missing_text', 'text')
    if (plan.steps?.length) add('unexpected_field', 'steps')
    return issues
  }
  plan.exclude?.forEach((id, i) => {
    if (!env.knownIds.has(id) && plan.kind !== 'answer') add('foreign_id', `exclude.${i}`)
  })
  if (plan.kind === 'clarify') {
    if (!plan.question?.trim()) add('missing_question', 'question')
    if (plan.steps?.length) add('unexpected_field', 'steps')
    return issues
  }

  const steps = plan.steps ?? []
  if (env.noCandidates && steps.length) add('steps_forbidden', 'steps')
  if (steps.length === 0) add('empty_plan', 'steps')
  if (steps.length > env.maxSteps) add('too_many_steps', 'steps')
  if (issues.length) return issues

  const byId = new Map<string, PlanStep>()
  steps.forEach((s, i) => {
    if (byId.has(s.id)) add('duplicate_step', `steps.${i}.id`, s.id)
    byId.set(s.id, s)
  })

  steps.forEach((s, i) => {
    const base = `steps.${i}`
    const entry = env.registry.get(s.actionId)
    if (s.actionId === FAN_OUT_ID) {
      if (!fanOutOffered(env.shortlist)) add('not_shortlisted', `${base}.actionId`, s.id)
    } else if (s.actionId === REMINDERS_ID) {
      if (!remindersOffered(env.shortlist)) add('not_shortlisted', `${base}.actionId`, s.id)
    } else if (!entry) add('unknown_action', `${base}.actionId`, s.id)
    else if (!env.shortlist.has(s.actionId)) add('not_shortlisted', `${base}.actionId`, s.id)
    s.dependsOn.forEach((d, j) => {
      if (d === s.id) add('self_dependency', `${base}.dependsOn.${j}`, s.id)
      else if (!byId.has(d)) add('missing_dependency', `${base}.dependsOn.${j}`, s.id)
    })
  })

  // Cycles: Kahn's algorithm over declared edges.
  const indeg = new Map<string, number>()
  const out = new Map<string, string[]>()
  for (const s of byId.values()) {
    const deps = [...new Set(s.dependsOn)].filter((d) => byId.has(d) && d !== s.id)
    indeg.set(s.id, deps.length)
    for (const d of deps) out.set(d, [...(out.get(d) ?? []), s.id])
  }
  const queue = [...indeg].filter(([, n]) => n === 0).map(([id]) => id)
  let visited = 0
  while (queue.length) {
    const id = queue.shift() as string
    visited++
    for (const nx of out.get(id) ?? []) {
      indeg.set(nx, (indeg.get(nx) ?? 0) - 1)
      if (indeg.get(nx) === 0) queue.push(nx)
    }
  }
  if (visited < byId.size) add('cycle', 'steps')

  // References and args.
  steps.forEach((s, i) => {
    if (s.actionId === FAN_OUT_ID) {
      validateFanOut(s, i, byId, add)
      return
    }
    if (s.actionId === REMINDERS_ID) {
      validateReminders(s, i, byId, add)
      return
    }
    const entry = env.registry.get(s.actionId)
    if (!entry) return
    const inProps = (entry.description.inputSchema.properties ?? {}) as Record<string, JsonSchema>
    const probe = clone(s.args) as Record<string, unknown>
    const refPaths = new Set<string>()
    for (const r of refsOf(s)) {
      const path = `steps.${i}.args.${r.pointer.join('.')}`
      refPaths.add(r.pointer.join('.'))
      const parsed = parseRef(r.ref)
      if (!parsed) {
        add('ref_syntax', path, s.id)
        continue
      }
      const producer = byId.get(parsed.stepId)
      if (!producer) {
        add('ref_unknown_step', path, s.id)
        continue
      }
      if (!s.dependsOn.includes(parsed.stepId)) {
        add('ref_not_in_depends_on', path, s.id)
        continue
      }
      const prodEntry = env.registry.get(producer.actionId)
      if (!prodEntry) continue
      const node = schemaAtPath(prodEntry.description.outputSchema, parsed.segments)
      if (!node) {
        add('ref_path_unknown', path, s.id)
        continue
      }
      const want = r.pointer.length === 1 ? (nonNull(inProps[String(r.pointer[0])] ?? {}).type as string | undefined) : undefined
      // A nullable output is {"type":["string","null"]}. Its value type is the non-null one.
      const have = (Array.isArray(node.type) ? node.type.find((x) => x !== 'null') : node.type) as string | undefined
      if (want && have && want !== have && !(want === 'number' && have === 'integer')) {
        add('ref_type_mismatch', path, s.id)
        continue
      }
      setAt(probe, r.pointer, PLACEHOLDER[have ?? 'string'] ?? 'x')
    }
    const parsedArgs = entry.action.input.safeParse(probe)
    if (!parsedArgs.success) {
      for (const iss of parsedArgs.error.issues) {
        const p = iss.path.map(String).join('.')
        // A placeholder proves the type only. Its value is checked when the step runs.
        if (refPaths.has(p)) continue
        add('args_invalid', `steps.${i}.args${p ? `.${p}` : ''}`, s.id)
      }
    }
    for (const [k, v] of Object.entries(s.args)) {
      if (typeof v === 'string' && /^(id|.*Id)$/.test(k) && !env.knownIds.has(v)) add('foreign_id', `steps.${i}.args.${k}`, s.id)
    }
  })
  return issues
}

/** The fan-out names its audience and reps by reference. Its template holds a title and a due date only. */
function validateFanOut(s: PlanStep, i: number, byId: ReadonlyMap<string, PlanStep>, add: (code: PlanIssueCode, path: string, stepId?: string) => void): void {
  const base = `steps.${i}.args`
  const parsed = fanOutInput.safeParse(s.args)
  if (!parsed.success) {
    for (const iss of parsed.error.issues) add('args_invalid', `${base}.${iss.path.map(String).join('.')}`.replace(/\.$/, ''), s.id)
    return
  }
  const want: Array<[string, { $ref: string } | undefined, string, string]> = [
    ['audience', parsed.data.audience, 'M03.A03', 'items'],
    ['total', parsed.data.total, 'M03.A03', 'total'],
    ['reps', parsed.data.reps, 'M49.A09', 'members'],
  ]
  for (const [name, r, action, key] of want) {
    if (!r) continue
    const p = parseRef(r.$ref)
    const producer = p && byId.get(p.stepId)
    if (!p || !producer || producer.actionId !== action || p.segments.length !== 1 || p.segments[0]?.key !== key || p.segments[0].one || !s.dependsOn.includes(p.stepId)) add('fanout_ref_invalid', `${base}.${name}`, s.id)
  }
}

/** The reminders step names the overdue invoices and the template by reference. It carries no id and no date. */
function validateReminders(s: PlanStep, i: number, byId: ReadonlyMap<string, PlanStep>, add: (code: PlanIssueCode, path: string, stepId?: string) => void): void {
  const base = `steps.${i}.args`
  const parsed = remindersInput.safeParse(s.args)
  if (!parsed.success) {
    for (const iss of parsed.error.issues) add('args_invalid', `${base}.${iss.path.map(String).join('.')}`.replace(/\.$/, ''), s.id)
    return
  }
  const want: Array<[string, { $ref: string } | undefined, string, string, boolean]> = [
    ['invoices', parsed.data.invoices, 'M28.A10', 'items', false],
    ['total', parsed.data.total, 'M28.A10', 'total', false],
    ['template', parsed.data.template, 'M14.A03', 'items', true],
  ]
  for (const [name, r, action, key, one] of want) {
    if (!r) continue
    const p = parseRef(r.$ref)
    const producer = p && byId.get(p.stepId)
    const last = p?.segments[p.segments.length - 1]
    const shapeOk = !!p && (one ? p.segments.length === 2 && p.segments[0]?.key === key && p.segments[0].one && last?.key === 'id' : p.segments.length === 1 && last?.key === key && !last.one)
    if (!p || !producer || producer.actionId !== action || !shapeOk || !s.dependsOn.includes(p.stepId)) add('fanout_ref_invalid', `${base}.${name}`, s.id)
  }
}

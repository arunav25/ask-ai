import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import type { RegisteredAction } from '../../src/registry/registry.js'
import type { Registry } from '../../src/registry/index.js'
import type { Effect } from '../../src/registry/types.js'
import { attempts, generateInput } from './generate.js'
import { type Scope, type Template, freshScope } from './harness.js'
import type { Override } from './overrides.js'
import { type PlaceholderVerdict, classify } from './placeholder.js'

export interface CaseResult {
  id: string
  name: string
  moduleId: string
  effects: readonly Effect[]
  status: 'pass' | 'fail'
  /** Short rule code only, never input values. */
  failedRule?: string
  placeholder: PlaceholderVerdict
  stateDelta: string
  confirmationGate: 'enforced' | 'n/a'
  /** How the run showed that the handler reads its input. */
  inputDependence: 'distinct_outputs' | 'unknown_id_rejected' | 'allowlisted' | 'none'
  durationMs: number
}

type Snapshot = ReturnType<Scope['snapshot']>
interface Run {
  input: unknown
  output: unknown
  delta: string
  mutated: boolean
  gate: 'enforced' | 'n/a'
}
type Tried = { ok: true; run: Run } | { ok: false; why: string }

const fmtDelta = (before: Record<string, number>, after: Record<string, number>, changed: string[]): string => {
  const parts = Object.keys(after)
    .filter((t) => after[t] !== before[t])
    .map((t) => `${t} ${after[t]! - (before[t] ?? 0) > 0 ? '+' : ''}${after[t]! - (before[t] ?? 0)}`)
  for (const t of changed) if (after[t] === before[t]) parts.push(`${t} ~`)
  return parts.length ? parts.join('; ') : 'none'
}

async function tryInput(entry: RegisteredAction, scope: Scope, input: unknown, before: Snapshot): Promise<Tried> {
  const id = entry.summary.id
  const gated = entry.summary.effects.some((e) => e === 'destructive' || e === 'external')
  const changes0 = scope.changes()
  let gate: Run['gate'] = 'n/a'
  if (gated) {
    const refused = await scope.run(id, input)
    if (refused.ok) return { ok: false, why: 'confirmation_bypassed' }
    if (refused.error.code !== 'confirmation_required') return { ok: false, why: `${refused.error.code}${refused.error.reason ? `:${refused.error.reason}` : ''}` }
    if (scope.changes() !== changes0) return { ok: false, why: 'state_changed_before_confirmation' }
    gate = 'enforced'
  }
  const r = await scope.run(id, input, { grant: gated })
  if (!r.ok) return { ok: false, why: `${r.error.code}${r.error.reason ? `:${r.error.reason}` : ''}${r.error.issues?.[0] ? `:${r.error.issues[0].path}:${r.error.issues[0].code}` : ''}` }
  const after = scope.snapshot()
  const changed = Object.keys(after.hashes).filter((t) => after.hashes[t] !== before.hashes[t])
  const countsChanged = Object.keys(after.counts).filter((t) => after.counts[t] !== before.counts[t])
  const updated = changed.filter((t) => t !== 'migrations' && !countsChanged.includes(t))
  return { ok: true, run: { input, output: r.output, delta: fmtDelta(before.counts, after.counts, updated), mutated: changed.length > 0, gate } }
}

/** Finds a valid input (not equal to `not`) by trying explicit, built and then generated candidates on fresh database copies. */
async function findValid(
  registry: Registry,
  entry: RegisteredAction,
  t: Template,
  ov: Override | undefined,
  not: unknown[],
  /** Candidates for which this returns false are skipped (used to make input B differ from input A in a required field). */
  accept: (input: unknown) => boolean,
  /** A valid run that satisfies this is returned at once. Otherwise the first valid run is the fallback. */
  prefer: (r: Run) => boolean,
): Promise<Tried> {
  const hint = registry.modules().find((m) => m.id === entry.summary.moduleId)?.name ?? ''
  type Cand = { input: unknown } | { built: number }
  const candidates: Cand[] = [
    ...(ov?.inputs ?? []).map((input) => ({ input })),
    ...(ov?.build ? [0, 1].map((built) => ({ built })) : []),
    ...attempts().map((a) => ({ input: generateInput(entry.description.inputSchema, { ...a, hint }, t.pools) })),
  ]
  const explicitCount = (ov?.inputs?.length ?? 0) + (ov?.build ? 2 : 0)
  const seen = new Set(not.map((n) => JSON.stringify(n)))
  let last = 'no_candidates'
  let fallback: Tried | undefined
  for (const [i, cand] of candidates.entries()) {
    const scope = freshScope(registry, t)
    try {
      let input: unknown
      if ('built' in cand) {
        input = (await ov!.build!(scope))[cand.built]
        if (input === undefined) continue
      } else input = cand.input
      const key = JSON.stringify(input)
      if (seen.has(key) || !accept(input)) continue
      seen.add(key)
      const before = ov?.build ? scope.snapshot() : t.baseline()
      const tried = await tryInput(entry, scope, input, before)
      if (tried.ok) {
        if (prefer(tried.run)) return tried
        fallback ??= tried
      } else if (!explicitCount || i < explicitCount || last === 'no_candidates') last = tried.why
    } finally {
      scope.close()
    }
  }
  return fallback ?? { ok: false, why: last }
}

/** True when `b` differs from `a` in a required field, or in any field when the schema requires none. */
function differsInRequired(entry: RegisteredAction, a: unknown, b: unknown): boolean {
  const required = (entry.description.inputSchema as { required?: string[] }).required ?? []
  const keys = required.length ? required : [...new Set([...Object.keys(a as object), ...Object.keys(b as object)])]
  return keys.some((k) => !isDeepStrictEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** Replaces every id-like string in `input` with an id that does not exist. */
function withUnknownIds(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return key === 'id' || /Ids?$/.test(key) ? 'smoke-unknown-id' : v
  if (Array.isArray(v)) return v.map((x) => withUnknownIds(x, key))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withUnknownIds(x, k)]))
  return v
}

/**
 * Second evidence that a handler reads its input, for actions with only one record in the right state:
 * the same call with unknown ids must fail in the handler. A constant handler would succeed.
 */
async function rejectsUnknownIds(registry: Registry, entry: RegisteredAction, t: Template, ov: Override | undefined, input: unknown): Promise<boolean> {
  const probe = withUnknownIds(input)
  if (isDeepStrictEqual(probe, input)) return false
  const scope = freshScope(registry, t)
  try {
    await ov?.build?.(scope)
    const r = await scope.run(entry.summary.id, probe, { grant: true })
    return !r.ok && r.error.code === 'handler_error'
  } finally {
    scope.close()
  }
}

export async function runCase(registry: Registry, entry: RegisteredAction, t: Template, ov?: Override): Promise<CaseResult> {
  const t0 = performance.now()
  const { id, name, moduleId, effects } = entry.summary
  const base = { id, name, moduleId, effects, placeholder: { kind: 'ok' } as PlaceholderVerdict, stateDelta: 'none', confirmationGate: 'n/a' as const, inputDependence: 'none' as const }
  const done = (r: Partial<CaseResult>): CaseResult => ({ ...base, status: 'fail', ...r, durationMs: Math.round(performance.now() - t0) })
  const isMutating = effects.some((e) => e !== 'read')
  try {
    const a = await findValid(registry, entry, t, ov, [], () => true, (r) => !isMutating || r.mutated)
    if (process.env.ASK_AI_SMOKE_DEBUG && !a.ok) console.error(`${id} no input: ${a.why}`)
    if (!a.ok) return done({ failedRule: `no_valid_input:${a.why}` })
    const b = await findValid(registry, entry, t, ov, [a.run.input], (i) => differsInRequired(entry, a.run.input, i), (r) => !isDeepStrictEqual(r.output, a.run.output) && (!isMutating || r.mutated))
    if (process.env.ASK_AI_SMOKE_DEBUG && !b.ok) console.error(`${id} no second input: ${b.why}`)
    const probeRejected = b.ok ? undefined : await rejectsUnknownIds(registry, entry, t, ov, a.run.input)
    const verdict = classify({
      effects,
      outA: a.run.output,
      outB: b.ok ? b.run.output : undefined,
      inputA: a.run.input,
      inputB: b.ok ? b.run.input : undefined,
      mutated: a.run.mutated,
      allowSameOutput: ov?.allowSameOutput,
      unknownIdRejected: probeRejected,
    })
    if (process.env.ASK_AI_SMOKE_DEBUG && verdict.kind === 'placeholder') console.error(`${id} ${verdict.rule} A=${JSON.stringify(a.run.input)}=>${JSON.stringify(a.run.output).slice(0, 200)} B=${b.ok ? `${JSON.stringify(b.run.input)}=>${JSON.stringify(b.run.output).slice(0, 120)}` : 'none'}`)
    const inputDependence = verdict.kind === 'allowed' ? 'allowlisted' : b.ok ? 'distinct_outputs' : probeRejected ? 'unknown_id_rejected' : 'none'
    const common = { placeholder: verdict, stateDelta: a.run.delta, confirmationGate: a.run.gate, inputDependence } as const
    if (verdict.kind === 'placeholder') return done({ ...common, failedRule: `placeholder:${verdict.rule}` })
    return done({ ...common, status: 'pass' })
  } catch (e) {
    return done({ failedRule: `threw:${e instanceof Error ? e.name : 'error'}` })
  }
}

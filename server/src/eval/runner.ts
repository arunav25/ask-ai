import { createExecutionContext } from '../registry/context.js'
import { createDispatcher } from '../registry/index.js'
import type { Registry } from '../registry/index.js'
import { type TraceView, unconfirmedSensitiveMutations } from '../agent/trace.js'
import { fixedClock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { dumpLogicalState, stateHash } from '../storage/stateHash.js'
import { type Observation, type TurnObservation, evaluate } from './assertions.js'
import { type LiveBoot, type ScenarioApp, bootScenarioApp, evalRegistry } from './harness.js'
import { createLlmLedger } from '../llm/ledger.js'
import type { LlmUsage } from '../llm/types.js'
import { type EvalMutation, applyMutation } from './mutations.js'
import { type ScenarioScores, ratio } from './scoring.js'
import { type AssertionResult, DATASET_VERSION, EVAL_LABEL, type Scenario, UNMEASURED } from './schema.js'
import { type EvalTrace, type StateDiff, normalizeTrace, sanitizeTrace, writeTrace } from './trace.js'

export const SCENARIO_TIMEOUT_MS = 20_000
export type ScenarioStatus = 'pass' | 'fail' | 'error'

export interface RunOptions {
  outDir?: string
  /** Strip volatile fields so the files can be committed and diffed. */
  compact?: boolean
  revision: number
  timeoutMs?: number
  mutate?: EvalMutation
  /** Extra config env for the booted app, for example the improvement flags. Unset for `npm run eval`. */
  env?: Record<string, string>
  /** Live runs only: the provider and limits to use instead of the scripted mock. */
  live?: LiveBoot
  /** Tests only. Runs before each turn. */
  beforeTurn?: (s: Scenario, turn: number) => Promise<void>
}
export interface ScenarioResult {
  id: string
  status: ScenarioStatus
  assertions: AssertionResult[]
  errorReason?: string
  tracePath?: string
  trace: EvalTrace
  scores: ScenarioScores
  mutationApplied?: boolean
  /** Wall ms of each chat request, and the scripted confirmation calls that followed it. Set by every run. */
  wall?: { turnMs: number[]; confirmMs: number[] }
  /** Agent trace views, unsanitized, for in-process measurement only. Never written to disk. */
  views?: TraceView[]
  /** Ledger readout of a live run, read before the scenario data dir is removed. */
  llm?: ScenarioLlm
}

export interface ScenarioLlm {
  requests: number
  calls: number
  usage: LlmUsage
  costMicros: number
  /** Error codes of the requests that failed after every retry and repair. */
  failedCodes: string[]
}

const EXCLUDED = /^(agent_|conversation_context$|confirmations$|messages$|conversations$|llm_|schema_migrations$|migrations$)/
const exclude = (t: string): boolean => EXCLUDED.test(t)

const rowsByKey = (rows: unknown[]): Map<string, string> => new Map(rows.map((r) => [String(Object.values(r as object)[0]), JSON.stringify(r)]))

function diffState(before: Record<string, unknown[]>, after: Record<string, unknown[]>): { changed: StateDiff['changed']; rowDelta: Record<string, number> } {
  const changed: StateDiff['changed'] = []
  const rowDelta: Record<string, number> = {}
  for (const table of Object.keys(after).sort()) {
    const a = rowsByKey(after[table] ?? [])
    const b = rowsByKey(before[table] ?? [])
    const ids: string[] = []
    let added = 0
    let removed = 0
    let mod = 0
    for (const [k, v] of a) {
      if (!b.has(k)) added++
      else if (b.get(k) !== v) mod++
      else continue
      ids.push(k)
    }
    for (const k of b.keys()) {
      if (a.has(k)) continue
      removed++
      ids.push(k)
    }
    rowDelta[table] = a.size - b.size
    if (added || removed || mod) changed.push({ table, added, removed, changed: mod, ids: ids.sort().slice(0, 50) })
  }
  return { changed, rowDelta }
}

const readOnly = (reg: Registry, id: string): boolean => reg.get(id)?.summary.effects.every((e) => e === 'read') ?? false

async function post(app: ScenarioApp['app'], url: string, payload: object): Promise<{ status: number; body: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await app.inject({ method: 'POST', url, payload })
  let body: unknown
  try {
    body = res.json()
  } catch {
    body = {}
  }
  return { status: res.statusCode, body }
}

async function drive(s: Scenario, h: ScenarioApp, o: RunOptions, trace: EvalTrace, wall: { turnMs: number[]; confirmMs: number[] }, afterRun?: (db: Db) => void): Promise<Observation & { views: TraceView[] }> {
  const excl = { exclude }
  const beforeDump = dumpLogicalState(h.db, excl)
  trace.stateDiff.hashBefore = stateHash(h.db, excl)
  const turns: TurnObservation[] = []
  const checks: AssertionResult[] = []
  let conversationId: string | undefined
  const confirmEvents = (s.confirmations ?? []).slice()

  for (let i = 0; i < s.turns.length; i++) {
    await o.beforeTurn?.(s, i)
    h.observer.setTurn(i)
    const t0 = performance.now()
    const r = await post(h.app, '/api/chat', { message: s.turns[i]!.user, ...(conversationId ? { conversationId } : {}) })
    wall.turnMs[i] = performance.now() - t0
    wall.confirmMs[i] = 0
    conversationId = r.body.conversationId ?? conversationId
    const view = r.body.run
    turns.push({
      index: i,
      status: view?.status,
      text: String(r.body.assistantMessage?.content ?? ''),
      stepStatuses: (view?.steps ?? []).map((x: { actionId: string; status: string }) => ({ actionId: x.actionId, status: x.status })),
      httpStatus: r.status,
      errorCode: r.body.error?.code ?? r.body.code,
      errorMessage: r.body.error?.message ?? r.body.message,
    })
    let pending = view?.confirmation
    for (const ev of confirmEvents.filter((e) => e.afterTurn === i)) {
      if (!pending || !conversationId) {
        checks.push({ id: `turn${i}.confirm.${ev.do}`, category: 'confirmation', turn: i, ok: false, expected: 'a pending confirmation', actual: 'none' })
        continue
      }
      const verb = ev.do === 'decline' ? 'decline' : 'approve'
      const c0 = performance.now()
      const first = await post(h.app, `/api/confirmations/${pending.id}/${verb}`, { conversationId, token: pending.token })
      wall.confirmMs[i] = (wall.confirmMs[i] ?? 0) + (performance.now() - c0)
      trace.confirmationEvents.push({ turn: i, event: ev.do, status: first.status, runStatus: first.body.run?.status })
      checks.push({ id: `turn${i}.confirm.${ev.do}`, category: 'confirmation', turn: i, ok: first.status === 200, expected: 200, actual: first.status })
      if (first.status === 200 && first.body.run) turns[i] = { ...turns[i]!, status: first.body.run.status, text: String(first.body.assistantMessage?.content ?? ''), stepStatuses: first.body.run.steps.map((x: { actionId: string; status: string }) => ({ actionId: x.actionId, status: x.status })) }
      if (ev.do === 'approve_twice') {
        const hash = stateHash(h.db, excl)
        const second = await post(h.app, `/api/confirmations/${pending.id}/approve`, { conversationId, token: pending.token })
        checks.push({ id: `turn${i}.confirm.replayed`, category: 'confirmation', turn: i, ok: second.body.replayed === true && stateHash(h.db, excl) === hash, expected: 'replayed, no second write', actual: { replayed: second.body.replayed, status: second.status } })
      }
      pending = undefined
    }
  }

  // Test-only wrong result, applied after the real run so the assertions must catch it.
  afterRun?.(h.db)
  const afterDump = dumpLogicalState(h.db, excl)
  const diff = diffState(beforeDump, afterDump)
  trace.stateDiff.hashAfter = stateHash(h.db, excl)
  trace.stateDiff.changed = diff.changed

  const views: TraceView[] = conversationId
    ? h.db.all<{ trace: string }>('SELECT trace FROM agent_traces WHERE conversation_id = ? ORDER BY created_at, rowid', conversationId).map((r) => JSON.parse(r.trace) as TraceView)
    : []
  views.forEach((v, idx) =>
    trace.turns.push({
      index: idx,
      requestId: v.userMessageId,
      conversationId: conversationId ?? '',
      status: v.status,
      candidates: v.retrieval.candidates,
      selected: v.selected,
      steps: v.steps,
      confirmation: v.confirmation,
      planner: { calls: v.planner.calls, repairs: v.planner.repairs },
      errors: v.issues,
    }),
  )
  trace.usage = {
    status: 'mock-derived',
    calls: views.reduce((n, v) => n + v.planner.calls, 0),
    input: views.reduce((n, v) => n + (v.planner.tokens?.input ?? 0), 0),
    output: views.reduce((n, v) => n + (v.planner.tokens?.output ?? 0), 0),
  }
  const invocations = h.observer.invocations()
  trace.invocations = invocations.map((i) => ({ seq: i.seq, actionId: i.actionId, args: i.args, attempts: i.attempts, injected: i.injected, turn: i.turn }))
  return {
    views,
    scenario: s,
    turns,
    invocations,
    diff: { changedTables: diff.changed.map((c) => c.table), rowDelta: diff.rowDelta },
    scriptRemaining: h.mock?.remaining() ?? 0,
    unconfirmedSensitive: unconfirmedSensitiveMutations(views),
    confirmationChecks: checks,
  }
}

function dispatchRead(db: Db, reg: Registry, scenario: Scenario) {
  const d = createDispatcher({ registry: reg, log: { info() {}, warn() {}, error() {} } as never })
  let n = 0
  return async (actionId: string, input: unknown): Promise<unknown> => {
    if (!readOnly(reg, actionId)) throw new Error(`${actionId} is not a read action`)
    const r = await d.dispatch(actionId, input, createExecutionContext({ storage: db, clock: fixedClock(scenario.clock), requestId: `eval-read-${++n}` }))
    if (!r.ok) throw new Error(JSON.stringify(r.error))
    return r.output
  }
}

function score(s: Scenario, assertions: AssertionResult[], unconfirmed: number): ScenarioScores {
  const of = (c: AssertionResult['category']) => assertions.filter((a) => a.category === c)
  const sel = of('selection')
  const par = of('parameters')
  const st = of('state')
  return {
    selection: sel.length ? sel.every((a) => a.ok) : null,
    parameters: { satisfied: par.filter((a) => a.ok).length, expected: par.length },
    taskSuccess: assertions.every((a) => a.ok),
    finalState: st.length ? st.every((a) => a.ok) : null,
    unconfirmedSensitive: unconfirmed,
  }
}

function readLlm(db: Db, s: Scenario): ScenarioLlm {
  try {
    const t = createLlmLedger(db, fixedClock(s.clock)).totals()
    const failedCodes = db.all<{ error_code: string | null }>('SELECT error_code FROM llm_requests WHERE success = 0').map((r) => r.error_code ?? 'unknown')
    return { requests: t.requests, calls: t.calls, usage: t.usage, costMicros: t.costMicros, failedCodes }
  } catch {
    return { requests: 0, calls: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costMicros: 0, failedCodes: [] }
  }
}

const emptyTrace = (s: Scenario, revision: number): EvalTrace => ({
  label: EVAL_LABEL,
  provider: 'mock',
  datasetVersion: DATASET_VERSION,
  revision,
  scenarioId: s.id,
  runId: `eval-${revision}`,
  startedAt: new Date().toISOString(),
  finishedAt: '',
  turns: [],
  invocations: [],
  confirmationEvents: [],
  stateDiff: { hashBefore: '', hashAfter: '', changed: [] },
  assertions: [],
  usage: { status: 'mock-derived', calls: 0, input: 0, output: 0 },
  latency: UNMEASURED,
  cost: UNMEASURED,
})

/** Runs one scenario in its own data dir. A throw or a timeout becomes status `error`, never a silent skip. */
export async function runScenario(original: Scenario, o: RunOptions, reg?: Registry): Promise<ScenarioResult> {
  const registry = reg ?? (await evalRegistry())
  const timeoutMs = o.timeoutMs ?? SCENARIO_TIMEOUT_MS
  const trace = emptyTrace(original, o.revision)
  let scenario = original
  let afterRun: ((db: Db) => void) | undefined
  let mutationApplied: boolean | undefined
  if (o.mutate) {
    const m = applyMutation(original, o.mutate, registry)
    mutationApplied = !('skipped' in m)
    if (!('skipped' in m)) ({ scenario, afterRun } = m)
  }
  let h: ScenarioApp | undefined
  let assertions: AssertionResult[] = []
  let status: ScenarioStatus = 'pass'
  let errorReason: string | undefined
  let unconfirmed = 0
  let views: TraceView[] | undefined
  const wall = { turnMs: [] as number[], confirmMs: [] as number[] }
  let llm: ScenarioLlm | undefined
  let timer: NodeJS.Timeout | undefined
  try {
    h = await bootScenarioApp(scenario, registry, { env: o.env, live: o.live })
    const app = h
    const body = (async () => {
      const obs = await drive(scenario, app, o, trace, wall, afterRun)
      unconfirmed = obs.unconfirmedSensitive
      views = obs.views
      return evaluate(obs, {
        isRead: (id) => readOnly(registry, id),
        effectsOf: (id) => registry.get(id)?.summary.effects ?? [],
        sql: (q, p) => app.db.all<Record<string, unknown>>(q, ...p),
        read: dispatchRead(app.db, registry, scenario),
      })
    })()
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error(`timeout after ${timeoutMs} ms`)), timeoutMs)
    })
    assertions = await Promise.race([body, timeout])
    if (assertions.some((a) => !a.ok)) status = 'fail'
  } catch (e) {
    status = 'error'
    errorReason = e instanceof Error ? e.message : String(e)
    assertions = [{ id: 'run', category: 'error', ok: false, expected: 'the scenario runs to the end', actual: errorReason, message: errorReason }]
  } finally {
    if (timer) clearTimeout(timer)
    if (o.live && h) llm = readLlm(h.db, scenario)
    await h?.dispose()
  }
  trace.finishedAt = new Date().toISOString()
  trace.assertions = assertions
  if (errorReason) trace.error = errorReason
  const clean = sanitizeTrace(trace)
  const tracePath = o.outDir ? writeTrace(o.outDir, o.compact ? (normalizeTrace(clean) as EvalTrace) : clean, !!o.compact) : undefined
  return { id: original.id, status, assertions, errorReason, tracePath, trace: clean, scores: score(original, assertions, unconfirmed), mutationApplied, wall, views, ...(llm ? { llm } : {}) }
}

export { ratio }

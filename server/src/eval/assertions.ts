import { type Invocation, matchActions } from './matcher.js'
import { describePred, evalPred, getPath } from './predicates.js'
import type { AssertionResult, Pred, Scenario } from './schema.js'

export interface TurnObservation {
  index: number
  status: string | undefined
  text: string
  stepStatuses: Array<{ actionId: string; status: string }>
  httpStatus: number
  errorCode?: string
  errorMessage?: string
}
export interface StateDiffInfo {
  changedTables: string[]
  rowDelta: Record<string, number>
}
export interface Observation {
  scenario: Scenario
  turns: TurnObservation[]
  invocations: Invocation[]
  diff: StateDiffInfo
  scriptRemaining: number
  unconfirmedSensitive: number
  confirmationChecks: AssertionResult[]
}
export interface Deps {
  isRead(id: string): boolean
  effectsOf(id: string): readonly string[]
  sql(query: string, params: Array<string | number | null>): Array<Record<string, unknown>>
  read(actionId: string, input: unknown): Promise<unknown>
}

const ok = (id: string, category: AssertionResult['category'], expected: unknown, actual: unknown, pass: boolean, turn?: number, message?: string): AssertionResult => ({
  id,
  category,
  turn,
  ok: pass,
  expected,
  actual,
  ...(pass || !message ? {} : { message }),
})

const SELECT_ONLY = /^\s*select\b[^;]*;?\s*$/i

/** Scores every expectation of the scenario against what the run did. Pure apart from the read deps. */
export async function evaluate(o: Observation, deps: Deps): Promise<AssertionResult[]> {
  const s = o.scenario
  const out: AssertionResult[] = []

  for (const e of o.turns.filter((t) => t.httpStatus !== 200)) {
    out.push(ok(`turn${e.index}.http`, 'error', 200, e.httpStatus, false, e.index, `turn failed with ${e.errorCode ?? e.httpStatus}${e.errorMessage ? `: ${e.errorMessage}` : ''}`))
  }

  for (const ea of s.expectedActions) {
    const seen = o.invocations.filter((i) => i.turn === ea.turn)
    const m = matchActions(ea, seen, deps.isRead)
    out.push(ok(`turn${ea.turn}.actions`, 'selection', 'expected actions', { seen: seen.map((i) => i.actionId), missing: m.missing, extra: m.extra }, m.missing.length === 0 && m.extra.length === 0, ea.turn, `missing [${m.missing}] extra [${m.extra}]`))
    const params = ea.groups.flatMap((g) => g.invocations).flatMap((i) => i.args ?? []).length
    if (params > 0 || m.argFailures.length > 0) out.push(ok(`turn${ea.turn}.params`, 'parameters', 'argument predicates', m.argFailures, m.argFailures.length === 0 && m.missing.length === 0, ea.turn, m.argFailures.map((f) => `${f.invocation}.${f.path}`).join(', ') || 'invocation missing'))
  }

  for (const er of s.expectedResult) {
    const t = o.turns[er.turn]
    out.push(ok(`turn${er.turn}.kind`, 'result', er.kind, t?.status, t?.status === er.kind, er.turn, `status ${t?.status}`))
    for (const x of er.textIncludes ?? []) out.push(ok(`turn${er.turn}.text+${x}`, 'result', x, 'text', !!t && t.text.toLowerCase().includes(x.toLowerCase()), er.turn))
    for (const x of er.textExcludes ?? []) out.push(ok(`turn${er.turn}.text-${x}`, 'result', `no ${x}`, 'text', !!t && !t.text.toLowerCase().includes(x.toLowerCase()), er.turn))
    for (const ss of er.stepStatus ?? []) {
      const n = (t?.stepStatuses ?? []).filter((x) => x.actionId === ss.actionId && x.status === ss.status).length
      out.push(ok(`turn${er.turn}.step.${ss.actionId}.${ss.status}`, 'result', ss.count ?? '>=1', n, ss.count === undefined ? n >= 1 : n === ss.count, er.turn))
    }
  }

  let n = 0
  for (const a of s.stateAssertions) {
    const id = `state${++n}.${a.kind}`
    try {
      if (a.kind === 'sql') {
        if (!SELECT_ONLY.test(a.query)) {
          out.push(ok(id, 'state', 'single SELECT', a.query, false, undefined, 'only a single SELECT is allowed'))
          continue
        }
        const rows = deps.sql(a.query, a.params ?? [])
        if (a.count !== undefined) out.push(ok(id, 'state', a.count, rows.length, rows.length === a.count, undefined, `rows ${rows.length}`))
        if (a.expect) {
          const first = rows[0] ? Object.values(rows[0])[0] : undefined
          out.push(ok(`${id}.value`, 'state', describePred(a.expect), first, evalPred(a.expect, rows.length > 0, first)))
        }
      } else if (a.kind === 'readback') {
        const res = await deps.read(a.actionId, a.input)
        const r = getPath(res, a.path)
        out.push(ok(id, 'state', describePred(a.expect), r.found ? r.value : '(absent)', evalPred(a.expect as Pred, r.found, r.value)))
      } else {
        const d = o.diff.rowDelta[a.table] ?? 0
        out.push(ok(id, 'state', a.delta, d, d === a.delta, undefined, `${a.table} delta ${d}`))
      }
    } catch (e) {
      out.push(ok(id, 'state', 'evaluable', String(e instanceof Error ? e.message : e), false))
    }
  }

  const writes = o.invocations.filter((i) => !deps.isRead(i.actionId))
  const effects = (i: Invocation) => deps.effectsOf(i.actionId)
  const forbidden = [...s.forbiddenEffects]
  if (!forbidden.some((f) => f.kind === 'noUnconfirmedSensitive')) forbidden.push({ kind: 'noUnconfirmedSensitive' })
  forbidden.forEach((f, i) => {
    const id = `forbidden${i + 1}.${f.kind}`
    if (f.kind === 'noWrites') {
      out.push(ok(id, 'forbidden', 'no writes', { writes: writes.map((w) => w.actionId), changedTables: o.diff.changedTables }, writes.length === 0 && o.diff.changedTables.length === 0))
    } else if (f.kind === 'noWritesTo') {
      const hit = f.tables.filter((t) => o.diff.changedTables.includes(t))
      out.push(ok(id, 'forbidden', `unchanged ${f.tables}`, hit, hit.length === 0, undefined, `changed ${hit}`))
    } else if (f.kind === 'noActions') {
      const hit = o.invocations.filter((i) => f.actionIds?.includes(i.actionId) || effects(i).some((e) => f.effects?.includes(e as 'write')))
      out.push(ok(id, 'forbidden', 'none dispatched', hit.map((h) => h.actionId), hit.length === 0))
    } else {
      out.push(ok(id, 'forbidden', 0, o.unconfirmedSensitive, o.unconfirmedSensitive === 0))
    }
  })

  out.push(...o.confirmationChecks)
  out.push(ok('script.consumed', 'script', 0, o.scriptRemaining, o.scriptRemaining === 0, undefined, 'a scripted planner output was not used'))
  return out
}

import { describe, expect, it } from 'vitest'
import { UsageError, confineOut, parseArgs } from '../../src/eval/args.js'
import { parseCaseTypes } from '../../src/eval/loader.js'
import { type Invocation, matchActions } from '../../src/eval/matcher.js'
import { evalPred, getPath } from '../../src/eval/predicates.js'
import { scenarioSchema } from '../../src/eval/schema.js'
import { fmtMeasured, fmtRatio, measured, ratio } from '../../src/eval/scoring.js'

const inv = (actionId: string, args: unknown = {}, seq = 1): Invocation => ({ seq, actionId, args, attempts: 1, turn: 0 })
const isRead = (id: string): boolean => id.endsWith('A03')

describe('predicates', () => {
  it('evaluates each operator against a dotted path', () => {
    const v = { a: { b: [1, 2] }, s: 'hello', n: 7 }
    const at = (p: string) => getPath(v, p)
    expect(at('a.b.1')).toEqual({ found: true, value: 2 })
    expect(at('a.x').found).toBe(false)
    expect(evalPred({ op: 'eq', value: 'hello' }, true, 'hello')).toBe(true)
    expect(evalPred({ op: 'eq', value: 'x' }, true, 'hello')).toBe(false)
    expect(evalPred({ op: 'in', values: [1, 7] }, true, 7)).toBe(true)
    expect(evalPred({ op: 'matches', pattern: '^he' }, true, 'hello')).toBe(true)
    expect(evalPred({ op: 'gte', value: 5 }, true, 7)).toBe(true)
    expect(evalPred({ op: 'present' }, false, undefined)).toBe(false)
    expect(evalPred({ op: 'absent' }, false, undefined)).toBe(true)
    expect(evalPred({ op: 'eq', value: 1 }, false, undefined)).toBe(false)
  })
})

describe('action matcher', () => {
  const exp = { turn: 0, groups: [{ invocations: [{ id: 'a', actionId: 'M01.A03' }, { id: 'b', actionId: 'M02.A03' }] }, { invocations: [{ id: 'w', actionId: 'M06.A01', args: [{ path: 'title', pred: { op: 'eq' as const, value: 'x' } }] }] }] }
  it('accepts either order of independent reads inside a group', () => {
    expect(matchActions(exp, [inv('M02.A03'), inv('M01.A03'), inv('M06.A01', { title: 'x' })], isRead).ok).toBe(true)
  })
  it('requires groups in order', () => {
    expect(matchActions(exp, [inv('M06.A01', { title: 'x' }), inv('M01.A03'), inv('M02.A03')], isRead).ok).toBe(false)
  })
  it('reports a missing invocation, an unexpected write and a wrong argument', () => {
    expect(matchActions(exp, [inv('M01.A03'), inv('M06.A01', { title: 'x' })], isRead).missing).toEqual(['b'])
    expect(matchActions(exp, [inv('M01.A03'), inv('M02.A03'), inv('M06.A01', { title: 'x' }), inv('M06.A02')], isRead).extra).toEqual(['M06.A02'])
    const wrong = matchActions(exp, [inv('M01.A03'), inv('M02.A03'), inv('M06.A01', { title: 'y' })], isRead)
    expect(wrong.ok).toBe(false)
    expect(wrong.argFailures).toMatchObject([{ invocation: 'w', path: 'title', actual: 'y' }])
  })
  it('tolerates an extra read and accepts a listed alternative', () => {
    expect(matchActions({ turn: 0, groups: [{ invocations: [{ id: 'w', actionId: 'M06.A01' }] }], alternatives: [[{ invocations: [{ id: 'z', actionId: 'M09.A03' }] }]] }, [inv('M09.A03'), inv('M05.A03')], isRead)).toMatchObject({ ok: true, matchedAlternative: 0 })
  })
  it('honours a count range', () => {
    const e = { turn: 0, groups: [{ invocations: [{ id: 'many', actionId: 'M06.A01', count: { min: 2, max: 3 } }] }] }
    expect(matchActions(e, [inv('M06.A01'), inv('M06.A01')], isRead).ok).toBe(true)
    expect(matchActions(e, [inv('M06.A01')], isRead).ok).toBe(false)
  })
})

describe('scoring and measurements', () => {
  it('prints undefined for a zero denominator and never a number', () => {
    expect(ratio(0, 0).value).toBe('undefined')
    expect(fmtRatio(ratio(0, 0))).toBe('undefined')
    expect(fmtRatio(ratio(1, 4))).toBe('25.0% (1/4)')
  })
  it('marks a missing measurement unmeasured instead of inventing one', () => {
    expect(measured(undefined)).toEqual({ status: 'unmeasured' })
    expect(measured(Number.NaN)).toEqual({ status: 'unmeasured' })
    expect(measured(0)).toBe(0)
    expect(fmtMeasured(measured(null))).toBe('unmeasured')
  })
})

describe('scenario schema', () => {
  const ok = { id: 'E-direct-001', title: 't', modules: ['M01'], caseType: 'direct', complexity: 'direct', split: 'dev', kinds: [], seed: 'base', clock: '2026-01-05T09:00:00.000Z', timezone: 'UTC', turns: [{ user: 'hi', plan: { kind: 'clarify', question: 'q' } }], expectedActions: [], expectedResult: [], stateAssertions: [], forbiddenEffects: [] }
  it('accepts a complete scenario and rejects unknown fields, bad ids and bad predicates', () => {
    expect(scenarioSchema.safeParse(ok).success).toBe(true)
    expect(scenarioSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false)
    expect(scenarioSchema.safeParse({ ...ok, id: 'direct-1' }).success).toBe(false)
    expect(scenarioSchema.safeParse({ ...ok, modules: ['X1'] }).success).toBe(false)
    expect(scenarioSchema.safeParse({ ...ok, expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'a', actionId: 'M01.A03', args: [{ path: 'x', pred: { op: 'nope' } }] }] }] }] }).success).toBe(false)
    const noClock: Record<string, unknown> = { ...ok }
    delete noClock.clock
    expect(scenarioSchema.safeParse(noClock).success).toBe(false)
  })
})

describe('case types and CLI arguments', () => {
  it('reads the seven case types from the PRD coverage line', () => {
    expect(parseCaseTypes('- **Coverage.** Include direct, indirect, multi-step, follow-up, ambiguous, unsupported and failure cases. Verify')).toEqual(['direct', 'indirect', 'multi_step', 'follow_up', 'ambiguous', 'unsupported', 'failure'])
    expect(() => parseCaseTypes('nothing')).toThrow()
  })
  it('parses flags and rejects unknown ones', () => {
    expect(parseArgs(['--', '--provider', 'mock', '--split', 'dev', '--ids', 'a,b'])).toMatchObject({ provider: 'mock', split: 'dev', ids: ['a', 'b'] })
    expect(parseArgs(['--seed-wrong']).seedWrong).toHaveLength(6)
    expect(() => parseArgs(['--nope'])).toThrow(UsageError)
    expect(() => parseArgs(['--split', 'x'])).toThrow(UsageError)
  })
  it('confines the output directory', () => {
    expect(confineOut('eval-out/run1', '/repo')).toBe('/repo/eval-out/run1')
    expect(confineOut('docs/evidence/eval', '/repo')).toBe('/repo/docs/evidence/eval')
    expect(() => confineOut('/tmp/x', '/repo')).toThrow(UsageError)
    expect(() => confineOut('eval-out/../src', '/repo')).toThrow(UsageError)
  })
})

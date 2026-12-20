import { describe, expect, it } from 'vitest'
import { type ValidationEnv, parseRef, validatePlan } from '../../src/agent/planValidator.js'
import type { Plan } from '../../src/agent/types.js'
import { sharedRegistry } from '../helpers.js'

async function env(over: Partial<ValidationEnv> = {}): Promise<ValidationEnv> {
  return {
    registry: await sharedRegistry(),
    shortlist: new Set(['M01.A01', 'M01.A02', 'M01.A03', 'M01.A07', 'M48.A03']),
    knownIds: new Set(['contact-known']),
    maxSteps: 8,
    noCandidates: false,
    ...over,
  }
}
const create = { firstName: 'A', lastName: 'B', email: 'a@b.test' }
const step = (id: string, actionId: string, args: Record<string, unknown> = {}, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const plan = (...steps: ReturnType<typeof step>[]): Plan => ({ kind: 'plan', steps })
const codes = async (p: Plan, over?: Partial<ValidationEnv>) => validatePlan(p, await env(over)).map((i) => i.code)

describe('validatePlan', () => {
  it('accepts a valid dependent plan', async () => {
    const p = plan(
      step('s1', 'M48.A03', { query: 'Ana' }),
      step('s2', 'M01.A01', create),
      step('s3', 'M01.A07', { id: { $ref: 's2.id' }, ownerId: { $ref: 's1.items[].id' } }, ['s1', 's2']),
    )
    expect(await codes(p)).toEqual([])
  })
  it('rejects an unknown action id', async () => {
    expect(await codes(plan(step('s1', 'M01.A99', {})))).toContain('unknown_action')
  })
  it('rejects a known action outside the shortlist', async () => {
    expect(await codes(plan(step('s1', 'M03.A01', {})))).toContain('not_shortlisted')
  })
  it('rejects a cycle', async () => {
    const p = plan(step('s1', 'M01.A02', { id: 'contact-known' }, ['s2']), step('s2', 'M01.A02', { id: 'contact-known' }, ['s1']))
    expect(await codes(p)).toContain('cycle')
  })
  it('rejects a self dependency, a missing dependency and a duplicate id', async () => {
    expect(await codes(plan(step('s1', 'M01.A02', { id: 'contact-known' }, ['s1'])))).toContain('self_dependency')
    expect(await codes(plan(step('s1', 'M01.A02', { id: 'contact-known' }, ['s9'])))).toContain('missing_dependency')
    expect(await codes(plan(step('s1', 'M01.A03'), step('s1', 'M01.A03')))).toContain('duplicate_step')
  })
  it('rejects bad references', async () => {
    const owner = (ref: string, deps: string[]) => plan(step('s1', 'M01.A01', create), step('s2', 'M01.A07', { id: { $ref: ref }, ownerId: null }, deps))
    expect(await codes(owner('s9.id', ['s1']))).toContain('ref_unknown_step')
    expect(await codes(owner('s1.id', []))).toContain('ref_not_in_depends_on')
    expect(await codes(owner('s1.nothing', ['s1']))).toContain('ref_path_unknown')
    expect(await codes(owner('s1.version', ['s1']))).toContain('ref_type_mismatch')
    expect(await codes(owner('not a ref', ['s1']))).toContain('ref_syntax')
  })
  it('rejects a forward reference through the dependency rule', async () => {
    const p = plan(step('s1', 'M01.A07', { id: { $ref: 's2.id' }, ownerId: null }, []), step('s2', 'M01.A01', create))
    expect(await codes(p)).toContain('ref_not_in_depends_on')
  })
  it('rejects args that fail the input schema, without echoing the value', async () => {
    const issues = validatePlan(plan(step('s1', 'M01.A01', { firstName: 'A', lastName: 'B', email: 'secret-not-an-email' })), await env())
    expect(issues).toContainEqual({ code: 'args_invalid', path: 'steps.0.args.email', stepId: 's1' })
    expect(JSON.stringify(issues)).not.toContain('secret-not-an-email')
  })
  it('rejects a literal id the conversation has not seen', async () => {
    expect(await codes(plan(step('s1', 'M01.A02', { id: 'contact-from-elsewhere' })))).toContain('foreign_id')
    expect(await codes(plan(step('s1', 'M01.A02', { id: 'contact-known' })))).toEqual([])
  })
  it('enforces the step cap, empty plans and the no-candidate rule', async () => {
    expect(await codes(plan(step('s1', 'M01.A03'), step('s2', 'M01.A03'), step('s3', 'M01.A03')), { maxSteps: 2 })).toContain('too_many_steps')
    expect(await codes({ kind: 'plan', steps: [] })).toContain('empty_plan')
    expect(await codes(plan(step('s1', 'M01.A03')), { noCandidates: true })).toContain('steps_forbidden')
  })
  it('checks the shape of each kind', async () => {
    expect(await codes({ kind: 'answer' })).toContain('missing_text')
    expect(await codes({ kind: 'clarify' })).toContain('missing_question')
    expect(await codes({ kind: 'clarify', question: 'x?', steps: [step('s1', 'M01.A03')] })).toContain('unexpected_field')
    expect(await codes({ kind: 'unsupported', text: 'no' })).toEqual([])
  })
  it('parses ref paths', () => {
    expect(parseRef('s1.items[].id')).toEqual({ stepId: 's1', segments: [{ key: 'items', one: true }, { key: 'id', one: false }] })
    expect(parseRef('s1')).toBeUndefined()
  })
})

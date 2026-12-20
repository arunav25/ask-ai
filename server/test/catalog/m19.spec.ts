import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M19 Surveys', () => {
  const h = useHarness()
  const c = coverage('M19', h)
  const survey = (name = `S-${Math.random()}`) => h.ok('M19.A01', { name })
  const q = (surveyId: string, key: string, over: Record<string, unknown> = {}) => h.ok('M19.A04', { surveyId, key, prompt: key, type: 'rating', ...over })

  c.smoke('M19.A01', 'creates a draft survey readable by get', async () => {
    const s = await survey('Pulse')
    expect(s.status).toBe('draft')
    expect(await h.ok('M19.A02', { surveyId: s.id })).toMatchObject({ name: 'Pulse', questions: [] })
  })
  c.invalid('M19.A01', 'blank name', { name: '' }, 'name')
  it('M19.A01 duplicate name is a conflict', async () => {
    await survey('Same')
    expect(reason(await h.fail('M19.A01', { name: 'Same' }))).toBe('conflict')
  })

  c.smoke('M19.A02', 'returns questions with branching rules', async () => {
    const s = await h.ok('M19.A02', { surveyId: 'survey-nps' })
    expect(s.questions.map((x: { key: string }) => x.key)).toEqual(['score', 'would_recommend', 'comment'])
    expect(s.questions[0].branching).toEqual([{ when: { op: 'lt', value: 3 }, goTo: 'sq-nps-comment' }])
  })
  c.invalid('M19.A02', 'missing id', {}, 'surveyId')
  it('M19.A02 unknown and other-workspace surveys are not_found', async () => {
    expect(reason(await h.fail('M19.A02', { surveyId: 'nope' }))).toBe('not_found')
    expect((await h.run('M19.A02', { surveyId: 'survey-nps' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M19.A03', 'lists surveys with response counts', async () => {
    const all = await h.ok('M19.A03', {})
    expect(all.items.find((s: { id: string }) => s.id === 'survey-nps').responseCount).toBe(4)
    expect((await h.ok('M19.A03', { status: 'closed' })).items.map((s: { id: string }) => s.id)).toEqual(['survey-onboarding'])
  })
  c.invalid('M19.A03', 'unknown status', { status: 'open' }, 'status')

  c.smoke('M19.A04', 'adds questions and keeps positions', async () => {
    const s = await survey()
    await q(s.id, 'a')
    const b = await q(s.id, 'b', { type: 'single_choice', options: ['x', 'y'], position: 1 })
    expect(b).toMatchObject({ position: 1, questionCount: 2 })
    expect((await h.ok('M19.A02', { surveyId: s.id })).questions.map((x: { key: string }) => x.key)).toEqual(['b', 'a'])
  })
  c.invalid('M19.A04', 'unknown type', { surveyId: 'a', key: 'k', prompt: 'p', type: 'essay' }, 'type')
  it('M19.A04 choice questions need options; duplicates conflict; published is locked', async () => {
    const s = await survey()
    expect(reason(await h.fail('M19.A04', { surveyId: s.id, key: 'k', prompt: 'p', type: 'single_choice' }))).toBe('validation_failed')
    expect(reason(await h.fail('M19.A04', { surveyId: s.id, key: 'k', prompt: 'p', type: 'text', options: ['a'] }))).toBe('validation_failed')
    await q(s.id, 'k')
    expect(reason(await h.fail('M19.A04', { surveyId: s.id, key: 'k', prompt: 'p', type: 'text' }))).toBe('conflict')
    expect(reason(await h.fail('M19.A04', { surveyId: 'survey-nps', key: 'late', prompt: 'p', type: 'text' }))).toBe('invalid_state')
    expect(reason(await h.fail('M19.A04', { surveyId: 'nope', key: 'k', prompt: 'p', type: 'text' }))).toBe('not_found')
  })

  c.smoke('M19.A05', 'updates prompt and required with a version bump', async () => {
    const s = await survey()
    const a = await q(s.id, 'a')
    const u = await h.ok('M19.A05', { surveyId: s.id, questionId: a.id, expectedVersion: a.version, prompt: 'New?', required: true })
    expect(u).toMatchObject({ prompt: 'New?', required: true, version: a.version + 1 })
    expect((await h.ok('M19.A02', { surveyId: s.id })).questions[0].prompt).toBe('New?')
  })
  c.invalid('M19.A05', 'no change given', { surveyId: 'a', questionId: 'b', expectedVersion: 1 }, 'prompt')
  it('M19.A05 stale version conflicts; published surveys are locked; options only for choices', async () => {
    const s = await survey()
    const a = await q(s.id, 'a')
    expect(reason(await h.fail('M19.A05', { surveyId: s.id, questionId: a.id, expectedVersion: 4, prompt: 'x' }))).toBe('version_conflict')
    expect(reason(await h.fail('M19.A05', { surveyId: s.id, questionId: a.id, expectedVersion: 1, options: ['x'] }))).toBe('validation_failed')
    expect(reason(await h.fail('M19.A05', { surveyId: 'survey-nps', questionId: 'sq-nps-score', expectedVersion: 1, prompt: 'x' }))).toBe('invalid_state')
    expect(reason(await h.fail('M19.A05', { surveyId: s.id, questionId: 'sq-nps-score', expectedVersion: 1, prompt: 'x' }))).toBe('not_found')
  })

  c.smoke('M19.A06', 'sets forward-only branching that changes the answer path', async () => {
    const s = await survey()
    const a = await q(s.id, 'a')
    const b = await q(s.id, 'b', { type: 'yes_no' })
    const d = await q(s.id, 'd', { type: 'text' })
    const r = await h.ok('M19.A06', { surveyId: s.id, questionId: a.id, expectedVersion: 1, rules: [{ when: { op: 'lt', value: 3 }, goTo: d.id }] })
    expect(r.branching).toHaveLength(1)
    await h.ok('M19.A07', { surveyId: s.id })
    expect((await h.ok('M19.A09', { surveyId: s.id, answers: { a: 1, d: 'slow' } })).pathQuestionIds).toEqual([a.id, d.id])
    expect((await h.ok('M19.A09', { surveyId: s.id, answers: { a: 5, b: true, d: 'ok' } })).pathQuestionIds).toEqual([a.id, b.id, d.id])
  })
  c.invalid('M19.A06', 'unknown operator', { surveyId: 'a', questionId: 'b', expectedVersion: 1, rules: [{ when: { op: 'like', value: 1 }, goTo: 'end' }] }, 'rules.0.when.op')
  it('M19.A06 rejects backward, unknown and mistyped targets; clears with an empty list', async () => {
    const s = await survey()
    const a = await q(s.id, 'a')
    const b = await q(s.id, 'b')
    const call = (qid: string, rules: unknown, v = 1) => h.fail('M19.A06', { surveyId: s.id, questionId: qid, expectedVersion: v, rules })
    expect(reason(await call(b.id, [{ when: { op: 'lt', value: 3 }, goTo: a.id }]))).toBe('validation_failed')
    expect(reason(await call(a.id, [{ when: { op: 'lt', value: 3 }, goTo: 'ghost' }]))).toBe('validation_failed')
    expect(reason(await call(a.id, [{ when: { op: 'eq', value: 'x' }, goTo: 'end' }]))).toBe('validation_failed')
    expect(reason(await call(a.id, [], 6))).toBe('version_conflict')
    await h.ok('M19.A06', { surveyId: s.id, questionId: a.id, expectedVersion: 1, rules: [{ when: { op: 'lt', value: 2 }, goTo: 'end' }] })
    expect((await h.ok('M19.A06', { surveyId: s.id, questionId: a.id, expectedVersion: 2, rules: [] })).branching).toBeNull()
    expect(reason(await h.fail('M19.A06', { surveyId: 'survey-nps', questionId: 'sq-nps-score', expectedVersion: 1, rules: [] }))).toBe('invalid_state')
  })

  c.smoke('M19.A07', 'publishes a draft survey with questions', async () => {
    const s = await survey()
    await q(s.id, 'a')
    const p = await h.ok('M19.A07', { surveyId: s.id })
    expect(p.status).toBe('published')
    expect((await h.ok('M19.A03', { status: 'published' })).items.map((x: { id: string }) => x.id)).toContain(s.id)
  })
  c.invalid('M19.A07', 'zero version', { surveyId: 'a', expectedVersion: 0 }, 'expectedVersion')
  it('M19.A07 needs questions and a draft; declares an external effect', async () => {
    expect(h.registry.get('M19.A07')?.summary.effects).toEqual(expect.arrayContaining(['write', 'external']))
    const s = await survey()
    expect(reason(await h.fail('M19.A07', { surveyId: s.id }))).toBe('precondition_failed')
    expect(reason(await h.fail('M19.A07', { surveyId: 'survey-nps' }))).toBe('invalid_state')
    await q(s.id, 'a')
    expect(reason(await h.fail('M19.A07', { surveyId: s.id, expectedVersion: 8 }))).toBe('version_conflict')
  })

  c.smoke('M19.A08', 'closes a published survey, which then rejects responses', async () => {
    const closed = await h.ok('M19.A08', { surveyId: 'survey-nps' })
    expect(closed.status).toBe('closed')
    expect(closed.closedAt).toBe('2026-01-05T09:00:00.000Z')
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-nps', answers: { score: 5 } }))).toBe('invalid_state')
  })
  c.invalid('M19.A08', 'missing id', {}, 'surveyId')
  it('M19.A08 only closes published surveys', async () => {
    expect(reason(await h.fail('M19.A08', { surveyId: 'survey-draft' }))).toBe('invalid_state')
    expect(reason(await h.fail('M19.A08', { surveyId: 'survey-onboarding' }))).toBe('invalid_state')
  })

  c.smoke('M19.A09', 'records a response linked to a contact; summary reflects it', async () => {
    const before = await h.ok('M19.A10', { surveyId: 'survey-nps' })
    const r = await h.ok('M19.A09', { surveyId: 'survey-nps', contactId: 'contact-sarah-chen', answers: { score: 5, would_recommend: true, comment: 'Nice' } })
    expect(r).toMatchObject({ completed: true, pathQuestionIds: ['sq-nps-score', 'sq-nps-recommend', 'sq-nps-comment'] })
    const after = await h.ok('M19.A10', { surveyId: 'survey-nps' })
    expect(after.responseCount).toBe(before.responseCount + 1)
  })
  c.invalid('M19.A09', 'answers missing', { surveyId: 'a' }, 'answers')
  it('M19.A09 low rating skips a question; answering a skipped question or missing a required one fails', async () => {
    const skip = await h.ok('M19.A09', { surveyId: 'survey-nps', answers: { score: 1, comment: 'bad' } })
    expect(skip.pathQuestionIds).toEqual(['sq-nps-score', 'sq-nps-comment'])
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-nps', answers: { score: 1, would_recommend: true } }))).toBe('validation_failed')
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-nps', answers: { would_recommend: true } }))).toBe('validation_failed')
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-nps', answers: { score: 9 } }))).toBe('validation_failed')
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-draft', answers: { resolved: true } }))).toBe('invalid_state')
    expect(reason(await h.fail('M19.A09', { surveyId: 'survey-nps', contactId: 'ghost', answers: { score: 4 } }))).toBe('not_found')
  })
  it('M19.A09 failed responses write nothing', async () => {
    const before = h.counts()
    await h.fail('M19.A09', { surveyId: 'survey-nps', answers: { score: 'high' } })
    expect(h.counts()).toEqual(before)
  })

  c.smoke('M19.A10', 'summarizes seeded responses', async () => {
    const s = await h.ok('M19.A10', { surveyId: 'survey-nps' })
    expect(s).toMatchObject({ responseCount: 4, completedCount: 2 })
    const score = s.questions.find((x: { key: string }) => x.key === 'score')
    expect(score).toMatchObject({ answered: 4, average: 3.5, counts: { '5': 1, '4': 1, '2': 1, '3': 1 } })
    expect(s.questions.find((x: { key: string }) => x.key === 'comment').answered).toBe(2)
    expect((await h.ok('M19.A10', { surveyId: 'survey-nps', from: '2025-12-22T00:00:00.000Z' })).responseCount).toBe(2)
  })
  c.invalid('M19.A10', 'bad timestamp', { surveyId: 'a', to: 'soon' }, 'to')
  it('M19.A10 an empty survey gives zero counts; unknown is not_found', async () => {
    const s = await h.ok('M19.A10', { surveyId: 'survey-draft' })
    expect(s).toEqual({ responseCount: 0, completedCount: 0, questions: [{ id: 'sq-draft-1', key: 'resolved', answered: 0, counts: {} }] })
    expect(reason(await h.fail('M19.A10', { surveyId: 'nope' }))).toBe('not_found')
  })

  c.complete()
})

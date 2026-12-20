import { describe, expect, it } from 'vitest'
import { evaluateConditions, pathThrough, safePattern, summarizeSurvey, validateSurveyAnswers, validateWorkflow } from '../../src/catalog/_shared/rules.js'
import type { SurveyQuestion, WorkflowStep } from '../../src/domain/types.js'

const base = { workspaceId: 'default', version: 1, createdAt: '', updatedAt: '' }
const step = (position: number, type: WorkflowStep['type'], config: unknown): WorkflowStep => ({ ...base, id: `s${position}`, workflowId: 'w', position, type, config: JSON.stringify(config) })
const question = (position: number, key: string, type: SurveyQuestion['type'], over: Partial<SurveyQuestion> = {}): SurveyQuestion => ({
  ...base, id: `q${position}`, surveyId: 's', position, key, prompt: key, type, required: false, options: null, branching: null, ...over,
})

describe('trigger conditions', () => {
  const ev = { source: 'facebook', score: 7, tag: 'VIP customer' }
  it('evaluates leaves', () => {
    expect(evaluateConditions({}, ev).matched).toBe(true)
    expect(evaluateConditions({ all: [{ field: 'source', op: 'eq', value: 'facebook' }, { field: 'score', op: 'gt', value: 5 }] }, ev).matched).toBe(true)
    expect(evaluateConditions({ all: [{ field: 'score', op: 'lt', value: 5 }] }, ev)).toEqual({ matched: false, failed: [{ field: 'score', op: 'lt' }] })
    expect(evaluateConditions({ all: [{ field: 'tag', op: 'contains', value: 'vip' }] }, ev).matched).toBe(true)
    expect(evaluateConditions({ all: [{ field: 'source', op: 'in', value: ['web', 'facebook'] }] }, ev).matched).toBe(true)
    expect(evaluateConditions({ all: [{ field: 'missing', op: 'exists' }] }, ev).matched).toBe(false)
    expect(evaluateConditions({ all: [{ field: 'score', op: 'gt', value: 'x' }] }, ev).matched).toBe(false)
  })
  it('combines all and any groups', () => {
    const tree = { all: [{ any: [{ field: 'source', op: 'eq' as const, value: 'web' }, { field: 'score', op: 'gte' as const, value: 7 }] }], any: [{ field: 'tag', op: 'exists' as const }] }
    expect(evaluateConditions(tree, ev).matched).toBe(true)
    expect(evaluateConditions(tree, { source: 'x', score: 1 }).matched).toBe(false)
  })
})

describe('workflow validation', () => {
  it('flags each class of problem', () => {
    const has = (id: string) => id === 'tpl-ok'
    expect(validateWorkflow([], has)[0]?.code).toBe('no_steps')
    expect(validateWorkflow([step(1, 'send_email', { templateId: 'tpl-ok' }), step(2, 'wait', { hours: 3 })], has)).toEqual([])
    expect(validateWorkflow([step(1, 'send_sms', { templateId: 'gone' })], has)[0]?.code).toBe('bad_template_ref')
    expect(validateWorkflow([step(1, 'wait', {})], has)[0]?.code).toBe('missing_config')
    expect(validateWorkflow([step(1, 'branch', { field: 'a', op: 'eq', value: 1, gotoPosition: 1 })], has)[0]?.code).toBe('backward_jump')
    expect(validateWorkflow([step(1, 'branch', { field: 'a', op: 'eq', value: 1, gotoPosition: 4 })], has)[0]?.code).toBe('bad_goto')
  })
})

describe('patterns and survey paths', () => {
  it('allows simple patterns and rejects nested quantifiers and bad syntax', () => {
    expect(safePattern('^[A-Z]{3}$')?.test('ABC')).toBe(true)
    expect(safePattern('(a+)+$')).toBeNull()
    expect(safePattern('[')).toBeNull()
    expect(safePattern('(?<x>a)\\1')).toBeNull()
  })
  const qs = [
    question(1, 'score', 'rating', { required: true, branching: JSON.stringify([{ when: { op: 'lt', value: 3 }, goTo: 'q4' }]) }),
    question(2, 'mid', 'yes_no'),
    question(3, 'pick', 'multi_choice', { options: JSON.stringify(['a', 'b']) }),
    question(4, 'why', 'text'),
  ]
  it('follows branching and falls through otherwise', () => {
    expect(pathThrough(qs, { score: 1 })).toEqual(['q1', 'q4'])
    expect(pathThrough(qs, { score: 5 })).toEqual(['q1', 'q2', 'q3', 'q4'])
    expect(pathThrough(qs, {})).toEqual(['q1', 'q2', 'q3', 'q4'])
  })
  it('validates answers by type and path', () => {
    const codes = (a: Record<string, unknown>) => validateSurveyAnswers(qs, a).errors.map((e) => `${e.key}:${e.code}`)
    expect(codes({ score: 5, pick: ['a'] })).toEqual([])
    expect(codes({ score: 5, pick: ['a', 'a'] })).toEqual(['pick:option'])
    expect(codes({ score: 1, mid: true })).toEqual(['mid:skipped_question'])
    expect(codes({ mid: true })).toEqual(['score:required'])
    expect(codes({ score: 2.5 })).toEqual(['score:range'])
    expect(validateSurveyAnswers(qs, { score: 5 }).completed).toBe(false)
  })
  it('summarizes counts and averages', () => {
    const s = summarizeSurvey(qs, [{ score: 4, pick: ['a', 'b'] }, { score: 2 }])
    expect(s[0]).toMatchObject({ answered: 2, average: 3, counts: { '4': 1, '2': 1 } })
    expect(s[2]?.counts).toEqual({ a: 1, b: 1 })
    expect(s[3]).toEqual({ id: 'q4', key: 'why', answered: 0 })
  })
})

import { describe, expect, it } from 'vitest'
import { followUpMode, isReversal, mergeFrame, recordRun, renderFrame, taskKey } from '../../src/agent/planFrame.js'
import type { Plan, StepRecord } from '../../src/agent/types.js'

const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const plan = (steps: ReturnType<typeof step>[], exclude?: string[]): Plan => ({ kind: 'plan', steps, ...(exclude ? { exclude } : {}) })

describe('plan frame', () => {
  it('keeps user exclusions across a rewrite and drops steps for excluded leads', () => {
    const first = mergeFrame(undefined, plan([step('a', 'M06.A01', { title: 'x', leadId: 'lead-1' }), step('b', 'M06.A01', { title: 'x', leadId: 'lead-2' })], ['lead-2']), 'c1', 'new')
    expect(first.plan.steps?.map((s) => s.id)).toEqual(['a'])
    expect(first.dropped).toEqual([{ stepId: 'b', reason: 'excluded' }])
    // The rewrite no longer mentions the exclusion. It still applies.
    const second = mergeFrame(first.frame, plan([step('a', 'M06.A01', { title: 'x', leadId: 'lead-1' }), step('b', 'M06.A01', { title: 'x', leadId: 'lead-2' })]), 'c1', 'refine_pending')
    expect(second.plan.steps?.map((s) => s.id)).toEqual(['a'])
    expect(second.frame.exclusions).toEqual(['lead-2'])
  })
  it('gives each lead one stable task key per conversation, whatever the due date', () => {
    const m = (due: string) => mergeFrame(undefined, plan([step('a', 'M06.A01', { title: 'x', leadId: 'lead-1', dueDate: due })]), 'c1', 'new')
    const k1 = m('2026-01-06').plan.steps?.[0]?.args.idempotencyKey
    expect(k1).toBe(taskKey('c1', 'lead-1'))
    expect(m('2026-01-07').plan.steps?.[0]?.args.idempotencyKey).toBe(k1)
    expect(taskKey('c2', 'lead-1')).not.toBe(k1)
    expect(m('2026-01-07').frame.dueDate).toBe('2026-01-07')
  })
  it('after a run, only the tasks of that run may change', () => {
    const run = recordRun({ audience: {}, exclusions: [] }, [{ id: 's', actionId: 'M06.A01', name: '', status: 'succeeded', verified: 'yes', output: { id: 'task-1', leadId: 'lead-1' } } as StepRecord])
    const r = mergeFrame(run, plan([step('a', 'M06.A06', { taskId: 'task-1', dueDate: '2026-01-06', expectedVersion: 1 }), step('b', 'M06.A06', { taskId: 'task-prior-1', dueDate: '2026-01-06', expectedVersion: 1 })]), 'c1', 'followup_run')
    expect(r.plan.steps?.map((s) => s.id)).toEqual(['a'])
    expect(r.dropped).toEqual([{ stepId: 'b', reason: 'not_from_run' }])
  })
  it('chooses the mode and renders counts, not ids', () => {
    const frame = recordRun({ audience: { campaignId: 'camp-x' }, exclusions: ['lead-9'], dueDate: '2026-01-06' }, [{ id: 's', actionId: 'M06.A01', name: '', status: 'succeeded', verified: 'yes', output: { id: 'task-1', leadId: 'lead-1' } } as StepRecord])
    expect(followUpMode(frame, { id: 'p' })).toBe('refine_pending')
    expect(followUpMode(frame, undefined)).toBe('followup_run')
    expect(followUpMode(undefined, undefined)).toBe('new')
    const text = renderFrame(frame, 'followup_run')
    expect(text).toContain('earlier run: 1 tasks')
    expect(text).not.toContain('lead-9')
    expect(Buffer.byteLength(text)).toBeLessThan(600)
  })
  it('treats cancelling a task or clearing an owner as a reversal', () => {
    expect(isReversal(step('a', 'M06.A10', { taskId: 't' }))).toBe(true)
    expect(isReversal(step('a', 'M03.A05', { leadId: 'l', ownerId: null }))).toBe(true)
    expect(isReversal(step('a', 'M03.A05', { leadId: 'l', ownerId: 'u' }))).toBe(false)
    expect(isReversal(step('a', 'M06.A06', { taskId: 't', dueDate: '2026-01-06' }))).toBe(false)
  })
})

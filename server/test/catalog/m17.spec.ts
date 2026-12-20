import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M17 Event Triggers', () => {
  const h = useHarness()
  const c = coverage('M17', h)
  const mk = (over: Record<string, unknown> = {}) => h.ok('M17.A01', { name: `T-${Math.random()}`, eventType: 'lead_created', ...over })

  c.smoke('M17.A01', 'creates a disabled trigger, bound to a workflow when given', async () => {
    const t = await mk({ workflowId: 'wf-lead-nurture' })
    expect(t).toMatchObject({ enabled: false, workflowId: 'wf-lead-nurture' })
    expect((await h.ok('M17.A02', { triggerId: t.id })).workflow).toMatchObject({ id: 'wf-lead-nurture', status: 'published' })
  })
  c.invalid('M17.A01', 'unknown event type', { name: 'x', eventType: 'nope' }, 'eventType')
  it('M17.A01 unknown workflow is not_found and creates nothing', async () => {
    const before = h.counts()
    expect(reason(await h.fail('M17.A01', { name: 'x', eventType: 'tag_added', workflowId: 'nope' }))).toBe('not_found')
    expect(h.counts()).toEqual(before)
  })

  c.smoke('M17.A02', 'returns seeded conditions and the bound workflow', async () => {
    const t = await h.ok('M17.A02', { triggerId: 'trg-new-lead' })
    expect(t).toMatchObject({ enabled: true, eventType: 'lead_created', conditions: { all: [{ field: 'source', op: 'eq', value: 'facebook' }] } })
    expect((await h.ok('M17.A02', { triggerId: 'trg-form-submitted' })).workflow).toBeNull()
  })
  c.invalid('M17.A02', 'missing id', {}, 'triggerId')
  it('M17.A02 unknown trigger is not_found', async () => {
    expect(reason(await h.fail('M17.A02', { triggerId: 'nope' }))).toBe('not_found')
  })

  c.smoke('M17.A03', 'filters by enabled flag, event type and workflow', async () => {
    expect((await h.ok('M17.A03', { enabled: true })).items.map((t: { id: string }) => t.id)).toEqual(['trg-new-lead'])
    expect((await h.ok('M17.A03', { eventType: 'form_submitted' })).total).toBe(1)
    expect((await h.ok('M17.A03', { workflowId: 'wf-paused' })).items).toEqual([])
  })
  c.invalid('M17.A03', 'enabled must be boolean', { enabled: 'yes' }, 'enabled')

  c.smoke('M17.A04', 'changes the event type of a disabled trigger', async () => {
    const t = await h.ok('M17.A04', { triggerId: 'trg-form-submitted', eventType: 'tag_added', expectedVersion: 1 })
    expect(t.eventType).toBe('tag_added')
    expect((await h.ok('M17.A02', { triggerId: t.id })).eventType).toBe('tag_added')
  })
  c.invalid('M17.A04', 'missing expectedVersion', { triggerId: 'a', eventType: 'tag_added' }, 'expectedVersion')
  it('M17.A04 refuses enabled triggers, stale versions and conditions that no longer fit', async () => {
    expect(reason(await h.fail('M17.A04', { triggerId: 'trg-new-lead', eventType: 'tag_added', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M17.A04', { triggerId: 'trg-form-submitted', eventType: 'tag_added', expectedVersion: 5 }))).toBe('version_conflict')
    const t = await mk()
    await h.ok('M17.A05', { triggerId: t.id, expectedVersion: 1, conditions: { all: [{ field: 'source', op: 'eq', value: 'web' }] } })
    expect(reason(await h.fail('M17.A04', { triggerId: t.id, eventType: 'tag_added', expectedVersion: 2 }))).toBe('validation_failed')
  })

  c.smoke('M17.A05', 'stores a valid condition tree', async () => {
    const t = await h.ok('M17.A05', { triggerId: 'trg-form-submitted', expectedVersion: 1, conditions: { any: [{ field: 'formId', op: 'eq', value: 'form-contact-us' }, { all: [{ field: 'contactId', op: 'exists' }] }] } })
    expect(t.version).toBe(2)
    expect((await h.ok('M17.A02', { triggerId: t.id })).conditions.any).toHaveLength(2)
  })
  c.invalid('M17.A05', 'unknown operator', { triggerId: 'a', expectedVersion: 1, conditions: { all: [{ field: 'source', op: 'like' }] } }, 'conditions.all.0')
  it('M17.A05 rejects fields that do not belong to the event type and stale versions', async () => {
    const e = await h.fail('M17.A05', { triggerId: 'trg-new-lead', expectedVersion: 1, conditions: { all: [{ field: 'tag', op: 'eq', value: 'x' }] } })
    expect(reason(e)).toBe('validation_failed')
    expect(reason(await h.fail('M17.A05', { triggerId: 'trg-new-lead', expectedVersion: 9, conditions: {} }))).toBe('version_conflict')
  })

  c.smoke('M17.A06', 'binds to a workflow', async () => {
    const t = await h.ok('M17.A06', { triggerId: 'trg-form-submitted', workflowId: 'wf-paused', expectedVersion: 1 })
    expect(t).toMatchObject({ workflowId: 'wf-paused', workflowStatus: 'paused' })
    expect((await h.ok('M17.A03', { workflowId: 'wf-paused' })).total).toBe(1)
  })
  c.invalid('M17.A06', 'missing workflowId', { triggerId: 'a', expectedVersion: 1 }, 'workflowId')
  it('M17.A06 unknown workflow is not_found; enabled trigger needs a published workflow', async () => {
    expect(reason(await h.fail('M17.A06', { triggerId: 'trg-new-lead', workflowId: 'nope', expectedVersion: 1 }))).toBe('not_found')
    expect(reason(await h.fail('M17.A06', { triggerId: 'trg-new-lead', workflowId: 'wf-paused', expectedVersion: 1 }))).toBe('invalid_state')
  })

  c.smoke('M17.A07', 'enables a trigger bound to a published workflow', async () => {
    const t = await mk({ workflowId: 'wf-lead-nurture' })
    expect((await h.ok('M17.A07', { triggerId: t.id })).enabled).toBe(true)
    expect((await h.ok('M17.A03', { enabled: true })).total).toBe(2)
  })
  c.invalid('M17.A07', 'zero version', { triggerId: 'a', expectedVersion: 0 }, 'expectedVersion')
  it('M17.A07 needs confirmation effects and refuses missing or unpublished workflows', async () => {
    expect(h.registry.get('M17.A07')?.summary.effects).toEqual(expect.arrayContaining(['write', 'external']))
    const unbound = await h.fail('M17.A07', { triggerId: 'trg-form-submitted' })
    expect(reason(unbound)).toBe('precondition_failed')
    const t = await mk({ workflowId: 'wf-draft-invalid' })
    expect(reason(await h.fail('M17.A07', { triggerId: t.id }))).toBe('precondition_failed')
    expect(reason(await h.fail('M17.A07', { triggerId: 'trg-new-lead' }))).toBe('invalid_state')
    expect((await h.ok('M17.A02', { triggerId: t.id })).enabled).toBe(false)
  })
  it('M17.A07 reads workflow state: a paused workflow blocks enabling (cross-module)', async () => {
    await h.ok('M16.A09', { workflowId: 'wf-lead-nurture' })
    const t = await mk({ workflowId: 'wf-lead-nurture' })
    expect(reason(await h.fail('M17.A07', { triggerId: t.id }))).toBe('precondition_failed')
  })

  c.smoke('M17.A08', 'disables an enabled trigger', async () => {
    expect((await h.ok('M17.A08', { triggerId: 'trg-new-lead' })).enabled).toBe(false)
    expect((await h.ok('M17.A02', { triggerId: 'trg-new-lead' })).enabled).toBe(false)
  })
  c.invalid('M17.A08', 'missing id', {}, 'triggerId')
  it('M17.A08 refuses an already disabled trigger', async () => {
    expect(reason(await h.fail('M17.A08', { triggerId: 'trg-form-submitted' }))).toBe('invalid_state')
  })

  c.smoke('M17.A09', 'evaluates a sample event and records one simulated firing', async () => {
    const before = h.counts()
    const hit = await h.ok('M17.A09', { triggerId: 'trg-new-lead', sampleEvent: { source: 'facebook' } })
    expect(hit).toMatchObject({ matched: true, failed: [], wouldRunWorkflowId: 'wf-lead-nurture', workflowStatus: 'published' })
    const miss = await h.ok('M17.A09', { triggerId: 'trg-new-lead', sampleEvent: { source: 'web' } })
    expect(miss).toMatchObject({ matched: false, failed: [{ field: 'source', op: 'eq' }], wouldRunWorkflowId: null })
    const after = h.counts()
    expect(after.trigger_firings).toBe((before.trigger_firings ?? 0) + 2)
    expect({ ...after, trigger_firings: 0 }).toEqual({ ...before, trigger_firings: 0 })
    const hist = await h.ok('M17.A10', { triggerId: 'trg-new-lead', matched: false })
    expect(hist.items.some((f: { id: string }) => f.id === miss.firingId)).toBe(true)
  })
  c.invalid('M17.A09', 'sample event with nested value', { triggerId: 'a', sampleEvent: { a: { b: 1 } } }, 'sampleEvent.a')
  it('M17.A09 would not run when the workflow is paused or the trigger is disabled', async () => {
    await h.ok('M16.A09', { workflowId: 'wf-lead-nurture' })
    const r = await h.ok('M17.A09', { triggerId: 'trg-new-lead', sampleEvent: { source: 'facebook' } })
    expect(r).toMatchObject({ matched: true, wouldRunWorkflowId: null, workflowStatus: 'paused' })
    expect(reason(await h.fail('M17.A09', { triggerId: 'nope', sampleEvent: {} }))).toBe('not_found')
  })
  it('M17.A09 an empty condition tree matches and numeric comparisons work', async () => {
    expect((await h.ok('M17.A09', { triggerId: 'trg-form-submitted', sampleEvent: {} })).matched).toBe(true)
    const t = await h.ok('M17.A01', { name: 'Overdue', eventType: 'invoice_overdue' })
    await h.ok('M17.A05', { triggerId: t.id, expectedVersion: 1, conditions: { all: [{ field: 'daysOverdue', op: 'gte', value: 15 }] } })
    expect((await h.ok('M17.A09', { triggerId: t.id, sampleEvent: { daysOverdue: 14 } })).matched).toBe(false)
    expect((await h.ok('M17.A09', { triggerId: t.id, sampleEvent: { daysOverdue: 16 } })).matched).toBe(true)
  })

  c.smoke('M17.A10', 'lists seeded firings newest first with filters; empty is a list', async () => {
    const all = await h.ok('M17.A10', { triggerId: 'trg-new-lead' })
    expect(all.total).toBe(3)
    expect(all.items[0].id).toBe('tfire-3')
    expect(all.items[0]).toMatchObject({ simulated: true, matched: true })
    expect((await h.ok('M17.A10', { triggerId: 'trg-new-lead', matched: false })).total).toBe(1)
    expect((await h.ok('M17.A10', { triggerId: 'trg-form-submitted' })).items).toEqual([])
  })
  c.invalid('M17.A10', 'offset below zero', { triggerId: 'a', offset: -1 }, 'offset')
  it('M17.A10 unknown trigger is not_found', async () => {
    expect(reason(await h.fail('M17.A10', { triggerId: 'nope' }))).toBe('not_found')
  })

  c.complete()
})

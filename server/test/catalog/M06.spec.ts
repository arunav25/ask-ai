import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => {
  h = await catalogHarness()
})
afterEach(() => h.close())

const CHEN = 'task-chen-proposal'
const DONE = 'task-okafor-done'

describe('M06 Tasks', () => {
  it('M06.A01 smoke: creates a linked task and logs it on the contact timeline', async () => {
    const out = await h.ok('M06.A01', { title: 'Call Sarah', contactId: 'contact-sarah-chen', ownerId: 'u-rep-ana', dueDate: '2026-02-01', priority: 'high' })
    expect(out).toMatchObject({ created: true, status: 'open', priority: 'high', ownerId: 'u-rep-ana', version: 1 })
    expect(h.repos().tasks.getOrThrow(out.id)).toMatchObject({ title: 'Call Sarah', contactId: 'contact-sarah-chen', dueDate: '2026-02-01' })
    expect(h.repos().activityEvents.find({ entityType: 'task', entityId: out.id })).toMatchObject({ contactId: 'contact-sarah-chen', kind: 'task.created' })
  })
  it('M06.A01 invalid: rejects empty title, bad date, bad priority and unknown keys', async () => {
    await h.invalid('M06.A01', { title: '' }, 'title')
    await h.invalid('M06.A01', { title: 'x', dueDate: '2026-02-30' }, 'dueDate')
    await h.invalid('M06.A01', { title: 'x', priority: 'asap' }, 'priority')
    const e = await h.fail('M06.A01', { title: 'x', bogus: 1 })
    expect(e.code).toBe('input_invalid')
  })
  it('M06.A01 domain: unknown or inactive references fail typed, idempotency key returns the same task', async () => {
    await h.reason('M06.A01', { title: 'x', contactId: 'nope' }, 'invalid_reference')
    await h.reason('M06.A01', { title: 'x', leadId: 'nope' }, 'invalid_reference')
    await h.reason('M06.A01', { title: 'x', ownerId: 'nope' }, 'invalid_reference')
    await h.reason('M06.A01', { title: 'x', ownerId: 'u-rep-dev' }, 'invalid_state')
    const a = await h.ok('M06.A01', { title: 'Once', idempotencyKey: 'k-1' })
    const b = await h.ok('M06.A01', { title: 'Twice', idempotencyKey: 'k-1' })
    expect(b).toMatchObject({ id: a.id, created: false, title: 'Once' })
    expect(h.repos().tasks.count({ idempotencyKey: 'k-1' })).toBe(1)
    const before = h.repos().tasks.count()
    await h.reason('M06.A01', { title: 'x', ownerId: 'nope' }, 'invalid_reference')
    expect(h.repos().tasks.count()).toBe(before)
  })

  it('M06.A02 smoke: returns the seeded task', async () => {
    expect(await h.ok('M06.A02', { taskId: CHEN })).toMatchObject({ id: CHEN, title: 'Send revised proposal', priority: 'high', status: 'open', dueDate: '2026-01-08', version: 1 })
  })
  it('M06.A02 invalid: rejects a malformed id; unknown id is not_found; other workspace cannot read', async () => {
    await h.invalid('M06.A02', { taskId: 'a b' }, 'taskId')
    await h.invalid('M06.A02', {}, 'taskId')
    await h.reason('M06.A02', { taskId: 'task-missing' }, 'not_found')
    await h.reason('M06.A02', { taskId: CHEN }, 'not_found', h.otherWorkspace())
  })

  it('M06.A03 smoke: filters, orders by due date and pages', async () => {
    const open = await h.ok('M06.A03', { status: 'open', ownerId: 'u-mgr-fay' })
    expect(open.items.map((i: { id: string }) => i.id)).toEqual(['task-chen-call', CHEN, 'task-okafor-contract', 'task-dup-a'])
    expect(open.total).toBe(4)
    const overdue = await h.ok('M06.A03', { status: 'open', dueTo: '2026-01-04' })
    expect(overdue.items.map((i: { id: string }) => i.id)).toEqual(['task-chen-call'])
    const page = await h.ok('M06.A03', { limit: 2 })
    expect(page.items).toHaveLength(2)
    expect(page.nextOffset).toBe(2)
    const byText = await h.ok('M06.A03', { query: 'renewal' })
    expect(byText.items.map((i: { id: string }) => i.id)).toEqual(['task-okafor-contract'])
    expect((await h.ok('M06.A03', { contactId: 'contact-sarah-okafor' })).total).toBe(3)
  })
  it('M06.A03 invalid: empty result is a list, bad limit and status are rejected', async () => {
    expect(await h.ok('M06.A03', { query: 'zzz-no-match' })).toMatchObject({ items: [], total: 0, nextOffset: null })
    await h.invalid('M06.A03', { limit: 0 }, 'limit')
    await h.invalid('M06.A03', { status: 'finished' }, 'status')
    expect((await h.ok('M06.A03', {}, h.otherWorkspace())).total).toBe(0)
  })

  it('M06.A04 smoke: sets and clears the description', async () => {
    const out = await h.ok('M06.A04', { taskId: CHEN, description: 'New text' })
    expect(out).toMatchObject({ description: 'New text', version: 2 })
    expect(h.repos().tasks.getOrThrow(CHEN).description).toBe('New text')
    expect((await h.ok('M06.A04', { taskId: CHEN, description: null })).description).toBeNull()
  })
  it('M06.A04 invalid: description is required and bounded', async () => {
    await h.invalid('M06.A04', { taskId: CHEN }, 'description')
    await h.invalid('M06.A04', { taskId: CHEN, description: 'x'.repeat(10_001) }, 'description')
    await h.reason('M06.A04', { taskId: 'task-missing', description: 'x' }, 'not_found')
  })

  it('M06.A05 smoke: assigns and clears the owner', async () => {
    expect(await h.ok('M06.A05', { taskId: 'task-omar-intro', ownerId: 'u-rep-ben' })).toMatchObject({ ownerId: 'u-rep-ben', version: 2 })
    expect(h.repos().tasks.getOrThrow('task-omar-intro').ownerId).toBe('u-rep-ben')
    expect((await h.ok('M06.A05', { taskId: 'task-omar-intro', ownerId: null })).ownerId).toBeNull()
  })
  it('M06.A05 invalid: owner must be a well formed, existing, active user', async () => {
    await h.invalid('M06.A05', { taskId: CHEN, ownerId: 'bad id' }, 'ownerId')
    await h.reason('M06.A05', { taskId: CHEN, ownerId: 'u-nobody' }, 'invalid_reference')
    await h.reason('M06.A05', { taskId: CHEN, ownerId: 'u-rep-dev' }, 'invalid_state')
    expect(h.repos().tasks.getOrThrow(CHEN).ownerId).toBe('u-mgr-fay')
  })

  it('M06.A06 smoke: sets and clears the due date', async () => {
    expect(await h.ok('M06.A06', { taskId: CHEN, dueDate: '2026-03-01' })).toMatchObject({ dueDate: '2026-03-01' })
    expect(h.repos().tasks.getOrThrow(CHEN).dueDate).toBe('2026-03-01')
    expect((await h.ok('M06.A06', { taskId: CHEN, dueDate: null })).dueDate).toBeNull()
  })
  it('M06.A06 invalid: rejects impossible calendar dates', async () => {
    await h.invalid('M06.A06', { taskId: CHEN, dueDate: '2026-13-01' }, 'dueDate')
    await h.invalid('M06.A06', { taskId: CHEN, dueDate: '01/02/2026' }, 'dueDate')
  })

  it('M06.A07 smoke: sets the priority', async () => {
    expect(await h.ok('M06.A07', { taskId: CHEN, priority: 'low' })).toMatchObject({ priority: 'low' })
    expect(h.repos().tasks.getOrThrow(CHEN).priority).toBe('low')
  })
  it('M06.A07 invalid: priority must be one of the four values', async () => {
    await h.invalid('M06.A07', { taskId: CHEN, priority: 'critical' }, 'priority')
    await h.invalid('M06.A07', { taskId: CHEN }, 'priority')
  })

  it('M06.A08 smoke: completes an open task with a timestamp and a timeline event', async () => {
    const out = await h.ok('M06.A08', { taskId: CHEN })
    expect(out).toMatchObject({ status: 'done', completedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().tasks.getOrThrow(CHEN).status).toBe('done')
    expect(h.repos().activityEvents.find({ entityId: CHEN, kind: 'task.completed' })).toBeDefined()
  })
  it('M06.A08 invalid: needs an id; done and cancelled tasks cannot be completed', async () => {
    await h.invalid('M06.A08', {}, 'taskId')
    await h.reason('M06.A08', { taskId: DONE }, 'invalid_state')
    await h.reason('M06.A08', { taskId: 'task-okafor-cancelled' }, 'invalid_state')
  })

  it('M06.A09 smoke: reopens a done task and clears completedAt', async () => {
    expect(h.repos().tasks.getOrThrow(DONE).completedAt).not.toBeNull()
    expect(await h.ok('M06.A09', { taskId: DONE })).toMatchObject({ status: 'open', completedAt: null })
    expect(h.repos().tasks.getOrThrow(DONE)).toMatchObject({ status: 'open', completedAt: null })
    await h.ok('M06.A09', { taskId: 'task-okafor-cancelled' })
  })
  it('M06.A09 invalid: an open task cannot be reopened', async () => {
    await h.invalid('M06.A09', { taskId: '' }, 'taskId')
    await h.reason('M06.A09', { taskId: CHEN }, 'invalid_state')
  })

  it('M06.A10 smoke: cancels an open task and it can be reopened', async () => {
    expect(await h.ok('M06.A10', { taskId: CHEN })).toMatchObject({ status: 'cancelled' })
    expect(h.repos().tasks.getOrThrow(CHEN).status).toBe('cancelled')
    expect(await h.ok('M06.A09', { taskId: CHEN })).toMatchObject({ status: 'open' })
  })
  it('M06.A10 invalid: only open tasks can be cancelled', async () => {
    await h.invalid('M06.A10', { taskId: CHEN, expectedVersion: 0 }, 'expectedVersion')
    await h.reason('M06.A10', { taskId: DONE }, 'invalid_state')
    await h.reason('M06.A10', { taskId: 'task-missing' }, 'not_found')
  })

  it('M06 effects: only cancel is destructive, searches and gets are reads', async () => {
    const effects = (id: string) => h.dispatcher.dispatch(id, {}, h.ctx()).then((r) => r.meta.effects)
    expect(await effects('M06.A10')).toEqual(['destructive'])
    expect(await effects('M06.A02')).toEqual(['read'])
    expect(await effects('M06.A03')).toEqual(['read'])
    for (const id of ['M06.A01', 'M06.A04', 'M06.A05', 'M06.A06', 'M06.A07', 'M06.A08', 'M06.A09']) expect(await effects(id)).toEqual(['write'])
  })

  it.each([
    ['M06.A04', { description: 'x' }],
    ['M06.A05', { ownerId: 'u-rep-ana' }],
    ['M06.A06', { dueDate: '2026-04-01' }],
    ['M06.A07', { priority: 'urgent' }],
    ['M06.A08', {}],
    ['M06.A10', {}],
  ])('M06 version conflict: %s with a stale expectedVersion changes nothing', async (id, extra) => {
    await h.ok('M06.A07', { taskId: CHEN, priority: 'low' }) // version 2
    const before = h.repos().tasks.getOrThrow(CHEN)
    const e = await h.reason(id, { taskId: CHEN, ...extra, expectedVersion: 1 }, 'version_conflict')
    expect(e.message).toContain('expected 1, current 2')
    expect(h.repos().tasks.getOrThrow(CHEN)).toEqual(before)
    // the right version succeeds
    await h.ok(id, { taskId: CHEN, ...extra, expectedVersion: 2 })
  })

  it('M06 workspace isolation: another workspace cannot change a seeded task', async () => {
    const other = h.otherWorkspace()
    await h.reason('M06.A07', { taskId: CHEN, priority: 'low' }, 'not_found', other)
    await h.reason('M06.A01', { title: 'x', contactId: 'contact-sarah-chen' }, 'invalid_reference', other)
    expect(h.repos().tasks.getOrThrow(CHEN).priority).toBe('high')
  })

  it('M06 cross-module: a created task shows up on the contact timeline via the activity log', async () => {
    const t = await h.ok('M06.A01', { title: 'Join', contactId: 'contact-unique-omar' })
    const rows = h.db.all<{ entity_id: string }>("SELECT entity_id FROM activity_events WHERE contact_id = 'contact-unique-omar' AND entity_type = 'task'")
    expect(rows.map((r) => r.entity_id)).toContain(t.id)
  })
})

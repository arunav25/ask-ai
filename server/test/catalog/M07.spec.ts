import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => {
  h = await catalogHarness()
})
afterEach(() => h.close())

const KICKOFF = 'note-chen-kickoff' // pinned, 2 revisions, contact + opportunity links
const PRICING = 'note-chen-pricing' // unpinned, 1 revision
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ids = (r: any): string[] => r.items.map((i: { id: string }) => i.id)

describe('M07 Notes', () => {
  it('M07.A01 smoke: creates a note with links, revision 1 and a timeline event', async () => {
    const out = await h.ok('M07.A01', { title: 'Call', body: 'Talked pricing', links: [{ entityType: 'contact', entityId: 'contact-unique-omar' }, { entityType: 'company', entityId: 'co-globex' }] })
    expect(out).toMatchObject({ title: 'Call', pinned: false, revision: 1, version: 1, authorId: 'u-mgr-fay' })
    expect(out.links).toHaveLength(2)
    const revs = await h.ok('M07.A10', { noteId: out.id })
    expect(revs.items).toMatchObject([{ revision: 1, body: 'Talked pricing' }])
    expect(h.repos().activityEvents.find({ entityId: out.id })).toMatchObject({ contactId: 'contact-unique-omar', kind: 'note.created' })
    expect(JSON.stringify(h.db.all('SELECT summary FROM activity_events WHERE entity_id = ?', out.id))).not.toContain('pricing')
  })
  it('M07.A01 invalid: needs a body and valid links; unknown targets are invalid_reference and write nothing', async () => {
    await h.invalid('M07.A01', {}, 'body')
    await h.invalid('M07.A01', { body: '' }, 'body')
    await h.invalid('M07.A01', { body: 'x', links: [{ entityType: 'invoice', entityId: 'i' }] }, 'links.0.entityType')
    const before = h.repos().notes.count()
    await h.reason('M07.A01', { body: 'x', links: [{ entityType: 'contact', entityId: 'contact-sarah-chen' }, { entityType: 'task', entityId: 'nope' }] }, 'invalid_reference')
    expect(h.repos().notes.count()).toBe(before)
  })

  it('M07.A02 smoke: returns the note with links and latest revision', async () => {
    const n = await h.ok('M07.A02', { noteId: KICKOFF })
    expect(n).toMatchObject({ id: KICKOFF, pinned: true, revision: 2, title: 'Kickoff summary' })
    expect(n.links).toEqual([{ entityType: 'contact', entityId: 'contact-sarah-chen' }, { entityType: 'opportunity', entityId: 'opp-chen-acme' }])
  })
  it('M07.A02 invalid: bad id, unknown id and other workspace', async () => {
    await h.invalid('M07.A02', { noteId: '../x' }, 'noteId')
    await h.reason('M07.A02', { noteId: 'note-missing' }, 'not_found')
    await h.reason('M07.A02', { noteId: KICKOFF }, 'not_found', h.otherWorkspace())
  })

  it('M07.A03 smoke: searches by text, by attached record and by pin, pinned first', async () => {
    expect(ids(await h.ok('M07.A03', { query: 'rollout' }))).toEqual([KICKOFF])
    const forChen = await h.ok('M07.A03', { entityType: 'contact', entityId: 'contact-sarah-chen' })
    expect(ids(forChen)).toEqual([KICKOFF, PRICING])
    expect(forChen.items[0]).toMatchObject({ pinned: true })
    expect(ids(await h.ok('M07.A03', { pinned: true }))).toEqual([KICKOFF])
    expect((await h.ok('M07.A03', { limit: 3 })).nextOffset).toBe(3)
  })
  it('M07.A03 invalid: entityType and entityId go together; no match is an empty list; wildcards are literal', async () => {
    await h.invalid('M07.A03', { entityType: 'contact' }, 'entityId')
    expect(await h.ok('M07.A03', { query: 'no-such-text' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M07.A03', { query: '%' })).total).toBe(0)
    await h.invalid('M07.A03', { limit: 101 }, 'limit')
  })

  it('M07.A04 smoke: update writes the next revision', async () => {
    const out = await h.ok('M07.A04', { noteId: PRICING, body: 'New pricing text' })
    expect(out).toMatchObject({ body: 'New pricing text', revision: 2, version: 2 })
    const revs = await h.ok('M07.A10', { noteId: PRICING })
    expect(revs.items.map((r: { revision: number; body: string }) => [r.revision, r.body])).toEqual([[1, 'Pricing discussed. She asked for an annual discount.'], [2, 'New pricing text']])
    expect(h.repos().notes.getOrThrow(PRICING).body).toBe('New pricing text')
  })
  it('M07.A04 invalid: needs a change field; identical content is a no-op without a revision', async () => {
    await h.invalid('M07.A04', { noteId: PRICING }, 'body')
    await h.invalid('M07.A04', { noteId: PRICING, body: '' }, 'body')
    const same = h.repos().notes.getOrThrow(PRICING).body
    const out = await h.ok('M07.A04', { noteId: PRICING, body: same })
    expect(out).toMatchObject({ version: 1, revision: 1 })
    expect(h.repos().noteRevisions.count({ noteId: PRICING })).toBe(1)
    await h.reason('M07.A04', { noteId: 'note-missing', body: 'x' }, 'not_found')
  })

  it('M07.A05 smoke: delete removes the note, revisions, links, tags and events', async () => {
    await h.ok('M08.A06', { tagId: 'tag-vip', entityType: 'note', entityId: KICKOFF })
    const out = await h.ok('M07.A05', { noteId: KICKOFF })
    expect(out).toMatchObject({ deleted: true, revisionsRemoved: 2, linksRemoved: 2 })
    expect(h.repos().notes.get(KICKOFF)).toBeUndefined()
    expect(h.repos().noteRevisions.count({ noteId: KICKOFF })).toBe(0)
    expect(h.repos().noteLinks.count({ noteId: KICKOFF })).toBe(0)
    expect(h.repos().tagAssignments.count({ entityId: KICKOFF })).toBe(0)
    expect(h.repos().activityEvents.count({ entityId: KICKOFF })).toBe(0)
    expect(h.db.all('PRAGMA foreign_key_check')).toEqual([])
    await h.reason('M07.A02', { noteId: KICKOFF }, 'not_found')
  })
  it('M07.A05 invalid: unknown note is not_found, other workspace cannot delete, repeat fails', async () => {
    await h.invalid('M07.A05', {}, 'noteId')
    await h.reason('M07.A05', { noteId: KICKOFF }, 'not_found', h.otherWorkspace())
    expect(h.repos().notes.get(KICKOFF)).toBeDefined()
    await h.ok('M07.A05', { noteId: PRICING })
    await h.reason('M07.A05', { noteId: PRICING }, 'not_found')
  })

  it('M07.A06 smoke: attaches once even when repeated', async () => {
    const a = await h.ok('M07.A06', { noteId: PRICING, entityType: 'company', entityId: 'co-acme' })
    expect(a.attached).toBe(true)
    const b = await h.ok('M07.A06', { noteId: PRICING, entityType: 'company', entityId: 'co-acme' })
    expect(b.attached).toBe(false)
    expect(h.repos().noteLinks.count({ noteId: PRICING, entityType: 'company', entityId: 'co-acme' })).toBe(1)
    expect(b.links).toHaveLength(2)
  })
  it('M07.A06 invalid: unknown record or note, bad entity type', async () => {
    await h.invalid('M07.A06', { noteId: PRICING, entityType: 'invoice', entityId: 'x' }, 'entityType')
    await h.reason('M07.A06', { noteId: PRICING, entityType: 'contact', entityId: 'nope' }, 'invalid_reference')
    await h.reason('M07.A06', { noteId: 'note-missing', entityType: 'contact', entityId: 'contact-sarah-chen' }, 'not_found')
    await h.reason('M07.A06', { noteId: PRICING, entityType: 'contact', entityId: 'contact-sarah-chen' }, 'not_found', h.otherWorkspace())
  })

  it('M07.A07 smoke: detaches and is idempotent', async () => {
    const a = await h.ok('M07.A07', { noteId: KICKOFF, entityType: 'opportunity', entityId: 'opp-chen-acme' })
    expect(a).toMatchObject({ detached: true, links: [{ entityType: 'contact', entityId: 'contact-sarah-chen' }] })
    expect(h.repos().noteLinks.count({ noteId: KICKOFF })).toBe(1)
    expect((await h.ok('M07.A07', { noteId: KICKOFF, entityType: 'opportunity', entityId: 'opp-chen-acme' })).detached).toBe(false)
  })
  it('M07.A07 invalid: bad entity type and unknown note', async () => {
    await h.invalid('M07.A07', { noteId: KICKOFF, entityType: 'x', entityId: 'y' }, 'entityType')
    await h.reason('M07.A07', { noteId: 'note-missing', entityType: 'contact', entityId: 'c' }, 'not_found')
  })

  it('M07.A08 smoke: pins, and pinning again is a no-op', async () => {
    expect(await h.ok('M07.A08', { noteId: PRICING })).toMatchObject({ pinned: true, version: 2 })
    expect(h.repos().notes.getOrThrow(PRICING).pinned).toBe(true)
    expect((await h.ok('M07.A08', { noteId: PRICING })).version).toBe(2)
    expect(ids(await h.ok('M07.A03', { pinned: true }))).toContain(PRICING)
  })
  it('M07.A08 invalid: bad ids and unknown note', async () => {
    await h.invalid('M07.A08', { noteId: 5 }, 'noteId')
    await h.reason('M07.A08', { noteId: 'note-missing' }, 'not_found')
  })

  it('M07.A09 smoke: unpins, and unpinning again is a no-op', async () => {
    expect(await h.ok('M07.A09', { noteId: KICKOFF })).toMatchObject({ pinned: false, version: 2 })
    expect(h.repos().notes.getOrThrow(KICKOFF).pinned).toBe(false)
    expect((await h.ok('M07.A09', { noteId: KICKOFF })).version).toBe(2)
  })
  it('M07.A09 invalid: bad version and unknown note', async () => {
    await h.invalid('M07.A09', { noteId: KICKOFF, expectedVersion: 'x' }, 'expectedVersion')
    await h.reason('M07.A09', { noteId: 'note-missing' }, 'not_found')
  })

  it('M07.A10 smoke: revisions come oldest first', async () => {
    const r = await h.ok('M07.A10', { noteId: KICKOFF })
    expect(r.items.map((i: { revision: number }) => i.revision)).toEqual([1, 2])
    expect(r.total).toBe(2)
    expect(r.items[0].body).toBe('Sarah wants a rollout.')
  })
  it('M07.A10 invalid: bad limit and unknown note', async () => {
    await h.invalid('M07.A10', { noteId: KICKOFF, limit: 0 }, 'limit')
    await h.reason('M07.A10', { noteId: 'note-missing' }, 'not_found')
  })

  it('M07 effects: delete is destructive, reads are read', async () => {
    const effects = (id: string) => h.dispatcher.dispatch(id, {}, h.ctx()).then((r) => r.meta.effects)
    expect(await effects('M07.A05')).toEqual(['destructive'])
    for (const id of ['M07.A02', 'M07.A03', 'M07.A10']) expect(await effects(id)).toEqual(['read'])
    for (const id of ['M07.A01', 'M07.A04', 'M07.A06', 'M07.A07', 'M07.A08', 'M07.A09']) expect(await effects(id)).toEqual(['write'])
  })

  it.each([
    ['M07.A04', { body: 'changed' }],
    ['M07.A08', {}],
  ])('M07 version conflict: %s with a stale expectedVersion changes nothing', async (id, extra) => {
    await h.ok('M07.A04', { noteId: PRICING, body: 'v2 text' }) // version 2
    const before = h.repos().notes.getOrThrow(PRICING)
    const e = await h.reason(id, { noteId: PRICING, ...extra, expectedVersion: 1 }, 'version_conflict')
    expect(e.message).toContain('expected 1, current 2')
    expect(h.repos().notes.getOrThrow(PRICING)).toEqual(before)
  })
  it('M07 version conflict: an unchanged update still checks expectedVersion', async () => {
    await h.ok('M07.A08', { noteId: PRICING })
    await h.reason('M07.A04', { noteId: PRICING, body: h.repos().notes.getOrThrow(PRICING).body, expectedVersion: 1 }, 'version_conflict')
  })

  it('M07 cross-module: attached notes appear in tag listings and a contact timeline', async () => {
    const n = await h.ok('M07.A01', { body: 'Tagged note', links: [{ entityType: 'contact', entityId: 'contact-sarah-chen' }] })
    await h.ok('M08.A06', { tagId: 'tag-vip', entityType: 'note', entityId: n.id })
    const recs = await h.ok('M08.A08', { tagId: 'tag-vip', entityType: 'note' })
    expect(recs.items).toMatchObject([{ entityType: 'note', entityId: n.id, title: 'Tagged note' }])
    expect(h.repos().activityEvents.count({ contactId: 'contact-sarah-chen', entityId: n.id })).toBe(1)
  })
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => {
  h = await catalogHarness()
})
afterEach(() => h.close())

const VIP = 'tag-vip'
const names = (r: { items: Array<{ name: string }> }) => r.items.map((i) => i.name)

describe('M08 Tags', () => {
  it('M08.A01 smoke: creates a tag with a default color', async () => {
    const t = await h.ok('M08.A01', { name: 'Hot lead' })
    expect(t).toMatchObject({ name: 'Hot lead', color: '#999999', version: 1 })
    expect(h.repos().tags.getOrThrow(t.id)).toMatchObject({ nameKey: 'hot lead' })
  })
  it('M08.A01 invalid: rejects empty names and bad colors; duplicates (any case) are typed and write nothing', async () => {
    await h.invalid('M08.A01', { name: '' }, 'name')
    await h.invalid('M08.A01', { name: 'x'.repeat(51) }, 'name')
    await h.invalid('M08.A01', { name: 'ok', color: 'red' }, 'color')
    const e = await h.reason('M08.A01', { name: '  vip ' }, 'duplicate')
    expect(e.message).toContain('(id: tag-vip)')
    expect(h.repos().tags.count()).toBe(5)
  })

  it('M08.A02 smoke: lists tags by name and filters by text', async () => {
    expect(names(await h.ok('M08.A02', {}))).toEqual(['At risk', 'Renewal', 'unused-tag', 'VIP', 'Webinar'])
    expect(names(await h.ok('M08.A02', { query: 'RE' }))).toEqual(['Renewal'])
    expect((await h.ok('M08.A02', { limit: 2 })).nextOffset).toBe(2)
  })
  it('M08.A02 invalid: bad limit; no match is an empty list; other workspace sees none', async () => {
    await h.invalid('M08.A02', { limit: 500 }, 'limit')
    expect(await h.ok('M08.A02', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M08.A02', {}, h.otherWorkspace())).total).toBe(0)
  })

  it('M08.A03 smoke: renames a tag, also to a different case of itself', async () => {
    expect(await h.ok('M08.A03', { tagId: VIP, name: 'Very important' })).toMatchObject({ name: 'Very important', version: 2 })
    expect(h.repos().tags.getOrThrow(VIP).nameKey).toBe('very important')
    expect((await h.ok('M08.A03', { tagId: VIP, name: 'VERY IMPORTANT' })).name).toBe('VERY IMPORTANT')
  })
  it('M08.A03 invalid: empty name, duplicate of another tag, unknown tag', async () => {
    await h.invalid('M08.A03', { tagId: VIP, name: ' ' }, 'name')
    await h.reason('M08.A03', { tagId: VIP, name: 'renewal' }, 'duplicate')
    await h.reason('M08.A03', { tagId: 'tag-missing', name: 'x' }, 'not_found')
    expect(h.repos().tags.getOrThrow(VIP).name).toBe('VIP')
  })

  it('M08.A04 smoke: sets the color', async () => {
    expect(await h.ok('M08.A04', { tagId: VIP, color: '#112233' })).toMatchObject({ color: '#112233' })
    expect(h.repos().tags.getOrThrow(VIP).color).toBe('#112233')
  })
  it('M08.A04 invalid: bad hex and unknown tag', async () => {
    await h.invalid('M08.A04', { tagId: VIP, color: '#FFF' }, 'color')
    await h.invalid('M08.A04', { tagId: VIP, color: '#GGGGGG' }, 'color')
    await h.reason('M08.A04', { tagId: 'tag-missing', color: '#112233' }, 'not_found')
  })

  it('M08.A05 smoke: deletes an unused tag', async () => {
    expect(await h.ok('M08.A05', { tagId: 'tag-unused' })).toEqual({ tagId: 'tag-unused', deleted: true })
    expect(h.repos().tags.get('tag-unused')).toBeUndefined()
  })
  it('M08.A05 invalid: a tag in use is refused and kept; unknown tag is not_found', async () => {
    await h.invalid('M08.A05', {}, 'tagId')
    await h.reason('M08.A05', { tagId: VIP }, 'invalid_state')
    expect(h.repos().tags.get(VIP)).toBeDefined()
    await h.reason('M08.A05', { tagId: 'tag-missing' }, 'not_found')
    await h.reason('M08.A05', { tagId: 'tag-unused' }, 'not_found', h.otherWorkspace())
  })

  it('M08.A06 smoke: applies a tag and is idempotent', async () => {
    const a = await h.ok('M08.A06', { tagId: 'tag-unused', entityType: 'task', entityId: 'task-chen-call' })
    expect(a.applied).toBe(true)
    expect((await h.ok('M08.A06', { tagId: 'tag-unused', entityType: 'task', entityId: 'task-chen-call' })).applied).toBe(false)
    expect(h.repos().tagAssignments.count({ tagId: 'tag-unused' })).toBe(1)
  })
  it('M08.A06 invalid: unknown tag, unknown record, bad type; other workspace cannot apply', async () => {
    await h.invalid('M08.A06', { tagId: VIP, entityType: 'invoice', entityId: 'x' }, 'entityType')
    await h.reason('M08.A06', { tagId: 'tag-missing', entityType: 'contact', entityId: 'contact-sarah-chen' }, 'not_found')
    await h.reason('M08.A06', { tagId: VIP, entityType: 'contact', entityId: 'contact-missing' }, 'invalid_reference')
    await h.reason('M08.A06', { tagId: VIP, entityType: 'contact', entityId: 'contact-unique-omar' }, 'not_found', h.otherWorkspace())
  })

  it('M08.A07 smoke: removes a tag and is idempotent', async () => {
    const a = await h.ok('M08.A07', { tagId: VIP, entityType: 'company', entityId: 'co-acme' })
    expect(a.removed).toBe(true)
    expect(h.repos().tagAssignments.find({ tagId: VIP, entityType: 'company', entityId: 'co-acme' })).toBeUndefined()
    expect((await h.ok('M08.A07', { tagId: VIP, entityType: 'company', entityId: 'co-acme' })).removed).toBe(false)
  })
  it('M08.A07 invalid: bad entity type and unknown tag', async () => {
    await h.invalid('M08.A07', { tagId: VIP, entityType: 'x', entityId: 'y' }, 'entityType')
    await h.reason('M08.A07', { tagId: 'tag-missing', entityType: 'contact', entityId: 'c' }, 'not_found')
  })

  it('M08.A08 smoke: lists records across modules with titles, ordered by type then title', async () => {
    const r = await h.ok('M08.A08', { tagId: VIP })
    expect(r.total).toBe(4)
    expect(r.items.map((i: { entityType: string }) => i.entityType)).toEqual(['company', 'contact', 'contact', 'opportunity'])
    expect(r.items[0]).toEqual({ entityType: 'company', entityId: 'co-acme', title: 'Acme Corp' })
    expect(r.items.map((i: { title: string }) => i.title)).toContain('Sarah Chen')
    const onlyContacts = await h.ok('M08.A08', { tagId: VIP, entityType: 'contact' })
    expect(onlyContacts.items.map((i: { entityId: string }) => i.entityId)).toEqual(['contact-dup-whitfield-a', 'contact-sarah-chen'])
  })
  it('M08.A08 invalid: unknown tag; an unused tag lists nothing; paging works', async () => {
    await h.invalid('M08.A08', { tagId: VIP, limit: 0 }, 'limit')
    await h.reason('M08.A08', { tagId: 'tag-missing' }, 'not_found')
    expect(await h.ok('M08.A08', { tagId: 'tag-unused' })).toMatchObject({ items: [], total: 0 })
    const p = await h.ok('M08.A08', { tagId: VIP, limit: 3, offset: 3 })
    expect(p).toMatchObject({ total: 4, nextOffset: null })
    expect(p.items).toHaveLength(1)
  })

  it('M08.A09 smoke: merge moves assignments, drops duplicates and deletes the source', async () => {
    // vip and webinar share contact-sarah-chen; webinar also has omar, lead-sarah-chen, dup-b.
    const out = await h.ok('M08.A09', { sourceId: 'tag-webinar', targetId: VIP })
    expect(out).toEqual({ targetId: VIP, moved: 3, duplicatesDropped: 1 })
    expect(h.repos().tags.get('tag-webinar')).toBeUndefined()
    expect(h.repos().tagAssignments.count({ tagId: VIP })).toBe(7)
    expect(h.repos().tagAssignments.count({ tagId: 'tag-webinar' })).toBe(0)
    expect(h.db.all('PRAGMA foreign_key_check')).toEqual([])
    const lead = await h.ok('M08.A08', { tagId: VIP, entityType: 'lead' })
    expect(lead.total).toBe(1)
  })
  it('M08.A09 invalid: self merge, unknown tags and a failed merge changes nothing', async () => {
    await h.invalid('M08.A09', { sourceId: VIP }, 'targetId')
    await h.reason('M08.A09', { sourceId: VIP, targetId: VIP }, 'invalid_input')
    const before = h.repos().tagAssignments.count()
    await h.reason('M08.A09', { sourceId: VIP, targetId: 'tag-missing' }, 'not_found')
    await h.reason('M08.A09', { sourceId: 'tag-missing', targetId: VIP }, 'not_found')
    expect(h.repos().tagAssignments.count()).toBe(before)
    expect(h.repos().tags.get(VIP)).toBeDefined()
  })

  it('M08.A10 smoke: counts per record type for all tags and for one tag', async () => {
    const one = await h.ok('M08.A10', { tagId: VIP })
    expect(one.items).toEqual([{ tagId: VIP, name: 'VIP', total: 4, byType: { company: 1, contact: 2, opportunity: 1 } }])
    const all = await h.ok('M08.A10', {})
    expect(all.total).toBe(5)
    expect(all.items.find((i: { tagId: string }) => i.tagId === 'tag-unused')).toMatchObject({ total: 0, byType: {} })
    expect(all.items.reduce((n: number, i: { total: number }) => n + i.total, 0)).toBe(14)
  })
  it('M08.A10 invalid: bad id, bad limit, unknown tag', async () => {
    await h.invalid('M08.A10', { tagId: 'bad id' }, 'tagId')
    await h.invalid('M08.A10', { limit: 0 }, 'limit')
    await h.reason('M08.A10', { tagId: 'tag-missing' }, 'not_found')
  })

  it('M08 effects: delete and merge are destructive, lists are reads', async () => {
    const effects = (id: string) => h.dispatcher.dispatch(id, {}, h.ctx()).then((r) => r.meta.effects)
    expect(await effects('M08.A05')).toEqual(['destructive'])
    expect(await effects('M08.A09')).toEqual(['destructive'])
    for (const id of ['M08.A02', 'M08.A08', 'M08.A10']) expect(await effects(id)).toEqual(['read'])
    for (const id of ['M08.A01', 'M08.A03', 'M08.A04', 'M08.A06', 'M08.A07']) expect(await effects(id)).toEqual(['write'])
  })

  it.each([
    ['M08.A03', { name: 'Renamed' }],
    ['M08.A04', { color: '#010203' }],
  ])('M08 version conflict: %s with a stale expectedVersion changes nothing', async (id, extra) => {
    await h.ok('M08.A04', { tagId: VIP, color: '#aaaaaa' }) // version 2
    const before = h.repos().tags.getOrThrow(VIP)
    const e = await h.reason(id, { tagId: VIP, ...extra, expectedVersion: 1 }, 'version_conflict')
    expect(e.message).toContain('expected 1, current 2')
    expect(h.repos().tags.getOrThrow(VIP)).toEqual(before)
  })

  it('M08 cross-module: applying a tag to a record from another module shows in listings and counts', async () => {
    await h.ok('M08.A06', { tagId: 'tag-unused', entityType: 'contact', entityId: 'contact-sarah-chen' })
    await h.ok('M08.A06', { tagId: 'tag-unused', entityType: 'note', entityId: 'note-chen-pricing' })
    const recs = await h.ok('M08.A08', { tagId: 'tag-unused' })
    expect(recs.items.map((i: { entityType: string }) => i.entityType)).toEqual(['contact', 'note'])
    expect((await h.ok('M08.A10', { tagId: 'tag-unused' })).items[0].byType).toEqual({ contact: 1, note: 1 })
  })
})

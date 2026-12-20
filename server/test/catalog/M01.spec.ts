import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseReasonId } from '../../src/catalog/_shared/errors.js'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => {
  h = await catalogHarness()
})
afterEach(() => h.close())

const CHEN = 'contact-sarah-chen'
const OKAFOR = 'contact-sarah-okafor'
const OMAR = 'contact-unique-omar'
const [DUP_A, DUP_B] = F.dupContacts

const newContact = (over: Record<string, unknown> = {}) => h.ok('M01.A01', { firstName: 'Ida', lastName: 'Kemp', email: 'ida.kemp@example.com', ...over })

describe('M01 contacts', () => {
  it('M01.A01 smoke: creates a contact that an independent read finds', async () => {
    const c = await newContact({ phone: '+1-555-0150', companyId: 'co-acme', ownerId: 'u-rep-ana' })
    expect(c).toMatchObject({ firstName: 'Ida', companyId: 'co-acme', ownerId: 'u-rep-ana', archived: false, version: 1 })
    expect(h.repos().contacts.get(c.id)).toMatchObject({ lastName: 'Kemp', email: 'ida.kemp@example.com' })
    expect(h.repos().activityEvents.find({ entityId: c.id, kind: 'contact.created' })).toBeDefined()
  })
  it('M01.A01 invalid: rejects bad email, missing name, unknown keys', async () => {
    await h.invalid('M01.A01', { firstName: 'A', lastName: 'B', email: 'nope' }, 'email')
    await h.invalid('M01.A01', { lastName: 'B', email: 'a@b.co' }, 'firstName')
    await h.invalid('M01.A01', { firstName: 'A', lastName: 'B', email: 'a@b.co', extra: 1 }, '')
  })
  it('M01.A01 domain: needs email or phone, rejects bad references, returns duplicate with the existing id', async () => {
    await h.reason('M01.A01', { firstName: 'A', lastName: 'B' }, 'invalid_input')
    await h.reason('M01.A01', { firstName: 'A', lastName: 'B', email: 'a@b.co', companyId: 'co-nope' }, 'invalid_reference')
    await h.reason('M01.A01', { firstName: 'A', lastName: 'B', email: 'a@b.co', ownerId: 'u-rep-dev' }, 'invalid_reference') // inactive
    const before = h.repos().contacts.count()
    const e = await h.reason('M01.A01', { firstName: 'S', lastName: 'C', email: 'SARAH.CHEN@acme.example.com' }, 'duplicate')
    expect(parseReasonId(e.message)).toBe(CHEN)
    expect(h.repos().contacts.count()).toBe(before)
  })

  it('M01.A02 smoke: returns the seeded contact with parsed preferences', async () => {
    const c = await h.ok('M01.A02', { id: CHEN })
    expect(c).toMatchObject({ firstName: 'Sarah', lastName: 'Chen', companyId: 'co-acme', ownerId: 'u-rep-ana', communicationPreferences: { email: true, sms: false, phone: true } })
  })
  it('M01.A02 invalid: rejects a bad id', async () => {
    await h.invalid('M01.A02', { id: 'bad id!' }, 'id')
    await h.reason('M01.A02', { id: 'contact-missing' }, 'not_found')
  })

  it('M01.A03 smoke: finds by name, company, tag and owner; empty result is not an error', async () => {
    const sarahs = await h.ok('M01.A03', { query: 'sarah' })
    expect(sarahs.items.map((x: { id: string }) => x.id)).toEqual([CHEN, OKAFOR])
    expect(sarahs.items[0]).toMatchObject({ name: 'Sarah Chen', version: 1 })
    const acme = await h.ok('M01.A03', { companyId: 'co-acme' })
    expect(acme.items.map((x: { id: string }) => x.id)).toContain(CHEN)
    const vip = await h.ok('M01.A03', { tagId: F.tags.vip })
    expect(vip.items.map((x: { id: string }) => x.id).sort()).toEqual([CHEN, DUP_A].sort())
    expect((await h.ok('M01.A03', { ownerId: 'u-rep-ben', query: 'okafor' })).total).toBe(1)
    expect(await h.ok('M01.A03', { query: 'zzz-nobody' })).toMatchObject({ items: [], total: 0, nextOffset: null })
    expect((await h.ok('M01.A03', { query: '%' })).total).toBe(0) // wildcards match literally
  })
  it('M01.A03 smoke: paginates deterministically and hides archived and merged contacts', async () => {
    const p1 = await h.ok('M01.A03', { limit: 2 })
    const p2 = await h.ok('M01.A03', { limit: 2, offset: 2 })
    expect(p1.nextOffset).toBe(2)
    expect(p1.items.map((x: { id: string }) => x.id)).not.toEqual(p2.items.map((x: { id: string }) => x.id))
    await h.ok('M01.A05', { id: OMAR })
    expect((await h.ok('M01.A03', { query: 'haddad' })).total).toBe(0)
    expect((await h.ok('M01.A03', { query: 'haddad', includeArchived: true })).total).toBe(1)
    await h.ok('M01.A06', { sourceId: DUP_B, targetId: DUP_A })
    expect((await h.ok('M01.A03', { query: 'whitfield', includeArchived: true })).total).toBe(1)
  })
  it('M01.A03 invalid: rejects limit out of range', async () => {
    await h.invalid('M01.A03', { limit: 101 }, 'limit')
    await h.invalid('M01.A03', { offset: -1 }, 'offset')
  })

  it('M01.A04 smoke: updates fields and logs activity', async () => {
    const u = await h.ok('M01.A04', { id: CHEN, lastName: 'Chen-Li', phone: '+1-555-0155' })
    expect(u).toMatchObject({ lastName: 'Chen-Li', phone: '+1-555-0155', version: 2 })
    expect(h.repos().contacts.getOrThrow(CHEN).lastName).toBe('Chen-Li')
  })
  it('M01.A04 invalid: rejects bad values; domain rules hold', async () => {
    await h.invalid('M01.A04', { id: CHEN, email: 'x' }, 'email')
    await h.reason('M01.A04', { id: CHEN }, 'invalid_input')
    await h.reason('M01.A04', { id: OMAR, email: 'sarah.okafor@northwind.example.com' }, 'duplicate')
    await h.reason('M01.A04', { id: CHEN, companyId: 'co-nope' }, 'invalid_reference')
    await h.reason('M01.A04', { id: CHEN, email: null, phone: null }, 'invalid_state')
    await h.reason('M01.A04', { id: 'contact-missing', lastName: 'X' }, 'not_found')
  })

  it('M01.A05 smoke: archives and the independent read shows it', async () => {
    const a = await h.ok('M01.A05', { id: OMAR })
    expect(a.archived).toBe(true)
    expect(h.repos().contacts.getOrThrow(OMAR).archived).toBe(true)
  })
  it('M01.A05 invalid: rejects missing id, unknown contact and double archive', async () => {
    await h.invalid('M01.A05', {}, 'id')
    await h.reason('M01.A05', { id: 'contact-missing' }, 'not_found')
    await h.ok('M01.A05', { id: OMAR })
    await h.reason('M01.A05', { id: OMAR }, 'invalid_state')
  })

  it('M01.A06 smoke: merge keeps references and fills only empty fields', async () => {
    const r = h.repos()
    const before = {
      leads: r.leads.list({ where: { contactId: DUP_B } }).map((l) => l.id),
      tasks: r.tasks.list({ where: { contactId: DUP_B } }).map((t) => t.id),
    }
    expect(before.leads).toEqual([F.dupLeads[1]])
    // Give the source an opportunity so repointing is observable on every table.
    h.db.run("UPDATE opportunities SET contact_id = ? WHERE id = 'opp-omar-small'", DUP_B)
    const m = await h.ok('M01.A06', { sourceId: DUP_B, targetId: DUP_A })
    expect(m.survivor).toMatchObject({ id: DUP_A, ownerId: 'u-rep-ana', companyId: 'co-acme', email: 'dana.whitfield@acme.example.com' })
    expect(m.filledFields).toEqual([])
    expect(m.source).toMatchObject({ archived: true, mergedIntoId: DUP_A })
    expect(r.contacts.getOrThrow(DUP_B)).toMatchObject({ archived: true, mergedIntoId: DUP_A })
    expect(r.leads.list({ where: { contactId: DUP_A } }).map((l) => l.id).sort()).toEqual([...F.dupLeads].sort())
    expect(r.tasks.list({ where: { contactId: DUP_A } }).map((t) => t.id).sort()).toEqual([...F.dupTasks].sort())
    expect(r.opportunities.get('opp-omar-small')?.contactId).toBe(DUP_A)
    // Notes, tags, relationships and activity moved to the target.
    expect(r.noteLinks.list({ where: { entityType: 'contact', entityId: DUP_A } }).map((l) => l.noteId).sort()).toEqual(['note-dup-a', 'note-dup-b'])
    const tags = r.tagAssignments.list({ where: { entityType: 'contact', entityId: DUP_A } }).map((t) => t.tagId).sort()
    expect(tags).toEqual([F.tags.renewal, F.tags.vip, F.tags.webinar].sort())
    const rels = r.contactRelationships.list().filter((x) => x.contactId === DUP_A || x.relatedContactId === DUP_A)
    expect(rels.map((x) => `${x.contactId}>${x.relatedContactId}:${x.type}`).sort()).toEqual([`${DUP_A}>${CHEN}:colleague`, `${DUP_A}>${OMAR}:referrer`])
    expect(r.activityEvents.list({ where: { contactId: DUP_B } })).toEqual([])
    expect(r.activityEvents.find({ entityId: 'lead-dup-whitfield-b' })?.contactId).toBe(DUP_A)
    expect(r.activityEvents.find({ entityId: DUP_A, kind: 'contact.merged' })).toBeDefined()
    // Nothing dangles.
    expect(h.db.all('PRAGMA foreign_key_check')).toEqual([])
    for (const t of ['note_links', 'tag_assignments']) {
      expect(h.db.all(`SELECT 1 FROM ${t} WHERE entity_type = 'contact' AND entity_id = ?`, DUP_B)).toEqual([])
    }
    // The merged-away contact is gone for readers.
    await h.reason('M01.A02', { id: DUP_B }, 'not_found')
    await h.reason('M01.A07', { id: DUP_B, ownerId: 'u-rep-ana' }, 'not_found')
  })
  it('M01.A06 smoke: fills empty target fields from the source', async () => {
    const m = await h.ok('M01.A06', { sourceId: DUP_A, targetId: DUP_B })
    expect(m.filledFields.sort()).toEqual(['companyId', 'ownerId'])
    expect(h.repos().contacts.getOrThrow(DUP_B)).toMatchObject({ ownerId: 'u-rep-ana', companyId: 'co-acme', email: 'dana.w@mail.example.com' })
    // The duplicate "colleague of Chen" link collapsed into one.
    expect(h.repos().contactRelationships.list({ where: { contactId: DUP_B, relatedContactId: CHEN } })).toHaveLength(1)
  })
  it('M01.A06 invalid: refuses self-merge, unknown, merged and stale versions', async () => {
    await h.invalid('M01.A06', { sourceId: DUP_B }, 'targetId')
    await h.reason('M01.A06', { sourceId: DUP_A, targetId: DUP_A }, 'invalid_state')
    await h.reason('M01.A06', { sourceId: DUP_A, targetId: 'contact-missing' }, 'not_found')
    await h.reason('M01.A06', { sourceId: DUP_A, targetId: DUP_B, expectedVersions: { target: 9 } }, 'version_conflict')
    expect(h.repos().contacts.getOrThrow(DUP_A).archived).toBe(false) // rolled back
    expect(h.repos().leads.getOrThrow(F.dupLeads[0]).contactId).toBe(DUP_A)
    await h.ok('M01.A06', { sourceId: DUP_B, targetId: DUP_A })
    await h.reason('M01.A06', { sourceId: DUP_B, targetId: DUP_A }, 'not_found')
  })

  it('M01.A07 smoke: assigns an owner that get shows, and clears it', async () => {
    const u = await h.ok('M01.A07', { id: OMAR, ownerId: 'u-rep-cleo' })
    expect(u.ownerId).toBe('u-rep-cleo')
    expect((await h.ok('M01.A02', { id: OMAR })).ownerId).toBe('u-rep-cleo')
    expect((await h.ok('M01.A07', { id: OMAR, ownerId: null })).ownerId).toBeNull()
  })
  it('M01.A07 invalid: rejects missing owner field, unknown or inactive user', async () => {
    await h.invalid('M01.A07', { id: OMAR }, 'ownerId')
    await h.reason('M01.A07', { id: OMAR, ownerId: 'u-nobody' }, 'invalid_reference')
    await h.reason('M01.A07', { id: OMAR, ownerId: 'u-rep-dev' }, 'invalid_reference')
    await h.reason('M01.A07', { id: 'contact-missing', ownerId: 'u-rep-ana' }, 'not_found')
  })

  it('M01.A08 smoke: merges preferences and keeps marketingOptIn in step', async () => {
    const u = await h.ok('M01.A08', { id: CHEN, sms: true, marketingOptIn: false })
    expect(u.communicationPreferences).toEqual({ email: true, sms: true, phone: true })
    expect(h.repos().contacts.getOrThrow(CHEN)).toMatchObject({ marketingOptIn: false })
  })
  it('M01.A08 invalid: rejects wrong types and an empty change', async () => {
    await h.invalid('M01.A08', { id: CHEN, sms: 'yes' }, 'sms')
    await h.reason('M01.A08', { id: CHEN }, 'invalid_input')
  })

  it('M01.A09 smoke: adds a relationship once (idempotent per pair and type)', async () => {
    const a = await h.ok('M01.A09', { contactId: OMAR, relatedContactId: CHEN, type: 'manager' })
    expect(a.created).toBe(true)
    const again = await h.ok('M01.A09', { contactId: OMAR, relatedContactId: CHEN, type: 'manager' })
    expect(again).toMatchObject({ id: a.id, created: false })
    expect(h.repos().contactRelationships.count({ contactId: OMAR, relatedContactId: CHEN })).toBe(1)
  })
  it('M01.A09 invalid: rejects bad type, self link and unknown contacts', async () => {
    await h.invalid('M01.A09', { contactId: OMAR, relatedContactId: CHEN, type: 'enemy' }, 'type')
    await h.reason('M01.A09', { contactId: OMAR, relatedContactId: OMAR, type: 'other' }, 'invalid_input')
    await h.reason('M01.A09', { contactId: OMAR, relatedContactId: 'contact-missing', type: 'other' }, 'invalid_reference')
    await h.reason('M01.A09', { contactId: 'contact-missing', relatedContactId: OMAR, type: 'other' }, 'not_found')
  })

  it('M01.A10 smoke: timeline is newest first and joins notes, tasks, leads and opportunities', async () => {
    const t = await h.ok('M01.A10', { contactId: CHEN })
    const times = t.items.map((e: { occurredAt: string }) => e.occurredAt)
    expect(times).toEqual([...times].sort().reverse())
    const byType = Object.fromEntries(t.items.map((e: { entityType: string; entityId: string }) => [`${e.entityType}:${e.entityId}`, e]))
    expect(byType['task:task-chen-proposal']).toMatchObject({ title: 'Send revised proposal', status: 'open' })
    expect(byType['note:note-chen-kickoff']).toMatchObject({ title: 'Kickoff summary' })
    expect(byType['lead:lead-sarah-chen']).toMatchObject({ status: 'qualified' })
    expect(byType['opportunity:opp-chen-acme']).toMatchObject({ title: 'Acme platform rollout', status: 'open' })
  })
  it('M01.A10 smoke: new mutations appear first, and an empty timeline is not an error', async () => {
    const fresh = await newContact()
    expect((await h.ok('M01.A10', { contactId: fresh.id })).items.map((e: { kind: string }) => e.kind)).toEqual(['contact.created'])
    await h.ok('M01.A07', { id: CHEN, ownerId: 'u-rep-ben' })
    expect((await h.ok('M01.A10', { contactId: CHEN, limit: 1 })).items[0]).toMatchObject({ kind: 'contact.owner_changed' })
    h.db.run('DELETE FROM activity_events WHERE contact_id = ?', fresh.id)
    expect(await h.ok('M01.A10', { contactId: fresh.id })).toMatchObject({ items: [], total: 0 })
  })
  it('M01.A10 invalid: rejects a bad limit and unknown contact', async () => {
    await h.invalid('M01.A10', { contactId: CHEN, limit: 0 }, 'limit')
    await h.reason('M01.A10', { contactId: 'contact-missing' }, 'not_found')
  })
})

describe('M01 cross-cutting', () => {
  it('J1 primitives: create, search, assign owner, get; a duplicate retry returns the same typed error', async () => {
    const c = await newContact({ firstName: 'Priya', lastName: 'Raman', email: 'priya.raman@example.com' })
    const found = await h.ok('M01.A03', { query: 'raman' })
    expect(found.items.map((x: { id: string }) => x.id)).toEqual([c.id])
    await h.ok('M01.A07', { id: c.id, ownerId: 'u-rep-eli' })
    expect(await h.ok('M01.A02', { id: c.id })).toMatchObject({ ownerId: 'u-rep-eli', version: 2 })
    const n = h.repos().contacts.count()
    const e1 = await h.reason('M01.A01', { firstName: 'Priya', lastName: 'Raman', email: 'priya.raman@example.com' }, 'duplicate')
    const e2 = await h.reason('M01.A01', { firstName: 'Priya', lastName: 'Raman', email: 'priya.raman@example.com' }, 'duplicate')
    expect(parseReasonId(e1.message)).toBe(c.id)
    expect(e2.message).toBe(e1.message)
    expect(h.repos().contacts.count()).toBe(n)
  })

  it('stale expectedVersion gives version_conflict and leaves the row unchanged', async () => {
    await h.ok('M01.A04', { id: CHEN, lastName: 'Chen2' }) // version 2
    const before = h.repos().contacts.getOrThrow(CHEN)
    for (const [id, extra] of [
      ['M01.A04', { lastName: 'X' }],
      ['M01.A05', {}],
      ['M01.A07', { ownerId: 'u-rep-ben' }],
      ['M01.A08', { sms: true }],
    ] as const) {
      const e = await h.reason(id, { id: CHEN, expectedVersion: 1, ...extra }, 'version_conflict')
      expect(e.message).toBe('Version conflict (expected 1, current 2)')
    }
    expect(h.repos().contacts.getOrThrow(CHEN)).toEqual(before)
    expect((await h.ok('M01.A04', { id: CHEN, expectedVersion: 2, lastName: 'Chen3' })).version).toBe(3)
  })

  it('another workspace cannot read or mutate seeded contacts', async () => {
    const other = h.otherWorkspace()
    await h.reason('M01.A02', { id: CHEN }, 'not_found', other)
    await h.reason('M01.A04', { id: CHEN, lastName: 'Z' }, 'not_found', other)
    await h.reason('M01.A07', { id: CHEN, ownerId: 'u-rep-ana' }, 'not_found', other)
    await h.reason('M01.A10', { contactId: CHEN }, 'not_found', other)
    expect(await h.ok('M01.A03', { query: 'chen' }, other)).toMatchObject({ items: [], total: 0 })
    // The same email is free in the other workspace.
    await h.ok('M01.A01', { firstName: 'S', lastName: 'C', email: 'sarah.chen@acme.example.com' }, other)
    expect(h.repos().contacts.getOrThrow(CHEN).lastName).toBe('Chen')
  })

  it('merge rolls back completely when a later step fails', async () => {
    h.db.exec("CREATE TRIGGER fail_merge BEFORE INSERT ON activity_events WHEN NEW.kind = 'contact.merged' BEGIN SELECT RAISE(ABORT, 'boom'); END")
    const { stateHash } = await import('../../src/storage/stateHash.js')
    const before = stateHash(h.db)
    const e = await h.fail('M01.A06', { sourceId: DUP_B, targetId: DUP_A })
    expect(e.code).toBe('handler_error')
    expect(stateHash(h.db)).toBe(before)
  })

  it('effects: archive and merge are destructive, reads are read-only', async () => {
    const reg = await import('../../src/catalog/M01-contacts.js')
    const fx = Object.fromEntries(reg.default.actions.map((a) => [a.id, a.effects[0]]))
    expect(fx).toEqual({
      'M01.A01': 'write', 'M01.A02': 'read', 'M01.A03': 'read', 'M01.A04': 'write', 'M01.A05': 'destructive',
      'M01.A06': 'destructive', 'M01.A07': 'write', 'M01.A08': 'write', 'M01.A09': 'write', 'M01.A10': 'read',
    })
  })
})

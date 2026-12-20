import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseReasonId } from '../../src/catalog/_shared/errors.js'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => {
  h = await catalogHarness()
})
afterEach(() => h.close())

const ACME = 'co-acme'
const [CO_A, CO_B] = F.dupCompanies
const ids = (page: Record<string, any>): string[] => page.items.map((x: { id: string }) => x.id) // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M02 companies', () => {
  it('M02.A01 smoke: creates a company that an independent read finds', async () => {
    const c = await h.ok('M02.A01', { name: 'Umbrella Ltd', domain: 'Umbrella.example.com', ownerId: 'u-rep-ana' })
    expect(c).toMatchObject({ name: 'Umbrella Ltd', domain: 'umbrella.example.com', ownerId: 'u-rep-ana', archived: false, version: 1 })
    expect(h.repos().companies.get(c.id)).toMatchObject({ name: 'Umbrella Ltd' })
    expect(ids(await h.ok('M02.A03', { query: 'umbrella' }))).toEqual([c.id])
  })
  it('M02.A01 invalid: rejects bad domain, missing name; domain rules hold', async () => {
    await h.invalid('M02.A01', { name: 'X', domain: 'not a domain' }, 'domain')
    await h.invalid('M02.A01', {}, 'name')
    await h.reason('M02.A01', { name: 'X', ownerId: 'u-nobody' }, 'invalid_reference')
    const e = await h.reason('M02.A01', { name: 'Acme again', domain: 'acme.example.com' }, 'duplicate')
    expect(parseReasonId(e.message)).toBe(ACME)
  })

  it('M02.A02 smoke: returns the seeded company', async () => {
    expect(await h.ok('M02.A02', { id: ACME })).toMatchObject({ name: 'Acme Corp', domain: 'acme.example.com', ownerId: 'u-rep-ana', accountManagerId: null, archived: false })
  })
  it('M02.A02 invalid: rejects bad id and unknown company', async () => {
    await h.invalid('M02.A02', { id: '' }, 'id')
    await h.reason('M02.A02', { id: 'co-missing' }, 'not_found')
  })

  it('M02.A03 smoke: searches by name, domain and owner, hides archived and merged', async () => {
    expect(ids(await h.ok('M02.A03', { query: 'northwind' }))).toEqual(['co-northwind'])
    expect(ids(await h.ok('M02.A03', { query: 'globex-industries' }))).toEqual([CO_A])
    expect(ids(await h.ok('M02.A03', { ownerId: 'u-rep-cleo' }))).toEqual(['co-initech'])
    expect(await h.ok('M02.A03', { query: 'oldco' })).toMatchObject({ items: [], total: 0 })
    expect(ids(await h.ok('M02.A03', { query: 'oldco', includeArchived: true }))).toEqual(['co-archived-oldco'])
    await h.ok('M02.A09', { sourceId: CO_B, targetId: CO_A })
    expect(ids(await h.ok('M02.A03', { query: 'Globex Industries', includeArchived: true }))).toEqual([CO_A])
    expect(await h.ok('M02.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0, nextOffset: null })
  })
  it('M02.A03 invalid: rejects limit out of range', async () => {
    await h.invalid('M02.A03', { limit: 500 }, 'limit')
  })

  it('M02.A04 smoke: renames and changes the domain', async () => {
    const u = await h.ok('M02.A04', { id: 'co-globex', name: 'Globex Corp', domain: null })
    expect(u).toMatchObject({ name: 'Globex Corp', domain: null, version: 2 })
    expect(h.repos().companies.getOrThrow('co-globex')).toMatchObject({ name: 'Globex Corp', domain: null })
  })
  it('M02.A04 invalid: rejects bad values and conflicts', async () => {
    await h.invalid('M02.A04', { id: ACME, domain: 'x' }, 'domain')
    await h.reason('M02.A04', { id: ACME }, 'invalid_input')
    await h.reason('M02.A04', { id: ACME, domain: 'northwind.example.com' }, 'duplicate')
    await h.reason('M02.A04', { id: 'co-missing', name: 'X' }, 'not_found')
  })

  it('M02.A05 smoke: archives; contacts keep their link', async () => {
    const a = await h.ok('M02.A05', { id: 'co-initech' })
    expect(a.archived).toBe(true)
    expect(h.repos().companies.getOrThrow('co-initech').archived).toBe(true)
    expect((await h.ok('M02.A03', { query: 'initech' })).total).toBe(0)
  })
  it('M02.A05 invalid: rejects missing id, unknown company, double archive', async () => {
    await h.invalid('M02.A05', {}, 'id')
    await h.reason('M02.A05', { id: 'co-missing' }, 'not_found')
    await h.reason('M02.A05', { id: 'co-archived-oldco' }, 'invalid_state')
  })

  it('M02.A06 smoke: links a contact and the company list shows it', async () => {
    const r = await h.ok('M02.A06', { companyId: 'co-initech', contactId: 'contact-unique-omar' })
    expect(r).toMatchObject({ companyId: 'co-initech', changed: true })
    expect(h.repos().contacts.getOrThrow('contact-unique-omar').companyId).toBe('co-initech')
    expect(ids(await h.ok('M02.A10', { companyId: 'co-initech' }))).toEqual(['contact-unique-omar'])
    expect(await h.ok('M02.A06', { companyId: 'co-initech', contactId: 'contact-unique-omar' })).toMatchObject({ changed: false })
  })
  it('M02.A06 invalid: rejects bad ids, archived company, unknown records', async () => {
    await h.invalid('M02.A06', { companyId: ACME }, 'contactId')
    await h.reason('M02.A06', { companyId: 'co-archived-oldco', contactId: 'contact-unique-omar' }, 'invalid_state')
    await h.reason('M02.A06', { companyId: 'co-missing', contactId: 'contact-unique-omar' }, 'not_found')
    await h.reason('M02.A06', { companyId: ACME, contactId: 'contact-missing' }, 'not_found')
  })

  it('M02.A07 smoke: unlinks a linked contact', async () => {
    const r = await h.ok('M02.A07', { companyId: ACME, contactId: 'contact-sarah-chen' })
    expect(r).toMatchObject({ companyId: null, changed: true })
    expect(h.repos().contacts.getOrThrow('contact-sarah-chen').companyId).toBeNull()
    expect(ids(await h.ok('M02.A10', { companyId: ACME }))).not.toContain('contact-sarah-chen')
  })
  it('M02.A07 invalid: refuses a contact that is not linked to that company', async () => {
    await h.invalid('M02.A07', { contactId: 'contact-sarah-chen' }, 'companyId')
    await h.reason('M02.A07', { companyId: 'co-northwind', contactId: 'contact-sarah-chen' }, 'invalid_state')
    expect(h.repos().contacts.getOrThrow('contact-sarah-chen').companyId).toBe(ACME)
  })

  it('M02.A08 smoke: assigns and clears an account manager', async () => {
    expect((await h.ok('M02.A08', { id: ACME, userId: 'u-mgr-fay' })).accountManagerId).toBe('u-mgr-fay')
    expect(h.repos().companies.getOrThrow(ACME).accountManagerId).toBe('u-mgr-fay')
    expect((await h.ok('M02.A08', { id: ACME, userId: null })).accountManagerId).toBeNull()
  })
  it('M02.A08 invalid: rejects missing userId, unknown and inactive users', async () => {
    await h.invalid('M02.A08', { id: ACME }, 'userId')
    await h.reason('M02.A08', { id: ACME, userId: 'u-nobody' }, 'invalid_reference')
    await h.reason('M02.A08', { id: ACME, userId: 'u-rep-dev' }, 'invalid_reference')
  })

  it('M02.A09 smoke: merge repoints contacts, opportunities, tags, notes and keeps nothing dangling', async () => {
    const r = h.repos()
    h.db.run("INSERT INTO tag_assignments (id, workspace_id, version, created_at, updated_at, tag_id, entity_type, entity_id) VALUES ('ta-x1','default',1,'t','t','tag-vip','company',?)", CO_A)
    h.db.run("INSERT INTO tag_assignments (id, workspace_id, version, created_at, updated_at, tag_id, entity_type, entity_id) VALUES ('ta-x2','default',1,'t','t','tag-vip','company',?)", CO_B)
    h.db.run("INSERT INTO tag_assignments (id, workspace_id, version, created_at, updated_at, tag_id, entity_type, entity_id) VALUES ('ta-x3','default',1,'t','t','tag-renewal','company',?)", CO_B)
    const m = await h.ok('M02.A09', { sourceId: CO_B, targetId: CO_A })
    expect(m.source).toMatchObject({ archived: true, mergedIntoId: CO_A })
    expect(m.survivor).toMatchObject({ id: CO_A, ownerId: 'u-rep-ben' })
    expect(m.filledFields).toEqual([])
    expect(r.contacts.list({ where: { companyId: CO_A } }).map((c) => c.id).sort()).toEqual([...F.dupCompanyContacts].sort())
    expect(r.contacts.count({ companyId: CO_B })).toBe(0)
    expect(r.opportunities.list({ where: { companyId: CO_A } }).map((o) => o.id).sort()).toEqual([...F.dupCompanyOpportunities].sort())
    expect(r.tagAssignments.list({ where: { entityType: 'company', entityId: CO_A } }).map((t) => t.tagId).sort()).toEqual(['tag-renewal', 'tag-vip'])
    expect(r.tagAssignments.count({ entityType: 'company', entityId: CO_B })).toBe(0)
    expect(h.db.all('PRAGMA foreign_key_check')).toEqual([])
    await h.reason('M02.A02', { id: CO_B }, 'not_found')
    await h.reason('M02.A06', { companyId: CO_B, contactId: 'contact-unique-omar' }, 'not_found')
  })
  it('M02.A09 smoke: fills empty target fields from the source', async () => {
    const m = await h.ok('M02.A09', { sourceId: CO_A, targetId: CO_B })
    expect(m.filledFields.sort()).toEqual(['domain', 'ownerId'])
    expect(h.repos().companies.getOrThrow(CO_B)).toMatchObject({ domain: 'globex-industries.example.com', ownerId: 'u-rep-ben' })
  })
  it('M02.A09 invalid: refuses self-merge, unknown, merged and stale versions', async () => {
    await h.invalid('M02.A09', { sourceId: CO_A }, 'targetId')
    await h.reason('M02.A09', { sourceId: CO_A, targetId: CO_A }, 'invalid_state')
    await h.reason('M02.A09', { sourceId: CO_A, targetId: 'co-missing' }, 'not_found')
    await h.reason('M02.A09', { sourceId: CO_B, targetId: CO_A, expectedVersions: { source: 5 } }, 'version_conflict')
    expect(h.repos().contacts.count({ companyId: CO_B })).toBe(2) // rolled back
    await h.ok('M02.A09', { sourceId: CO_B, targetId: CO_A })
    await h.reason('M02.A09', { sourceId: CO_B, targetId: CO_A }, 'not_found')
  })

  it('M02.A10 smoke: lists contacts of a company with a join to the contact module', async () => {
    const p = await h.ok('M02.A10', { companyId: ACME })
    expect(ids(p).sort()).toEqual(['contact-dup-whitfield-a', 'contact-sarah-chen'])
    expect(p.items.find((x: { id: string }) => x.id === 'contact-sarah-chen')).toMatchObject({ name: 'Sarah Chen', ownerId: 'u-rep-ana' })
    // A contact created through M01 shows up here, an archived one does not.
    const c = await h.ok('M01.A01', { firstName: 'Zed', lastName: 'Ames', email: 'zed@acme.example.com', companyId: ACME })
    expect(ids(await h.ok('M02.A10', { companyId: ACME }))).toContain(c.id)
    await h.ok('M01.A05', { id: c.id })
    expect(ids(await h.ok('M02.A10', { companyId: ACME }))).not.toContain(c.id)
    expect(ids(await h.ok('M02.A10', { companyId: ACME, includeArchived: true }))).toContain(c.id)
    expect(await h.ok('M02.A10', { companyId: 'co-initech' })).toMatchObject({ items: [], total: 0 })
  })
  it('M02.A10 invalid: rejects missing company id, bad paging and unknown company', async () => {
    await h.invalid('M02.A10', {}, 'companyId')
    await h.invalid('M02.A10', { companyId: ACME, limit: 0 }, 'limit')
    await h.reason('M02.A10', { companyId: 'co-missing' }, 'not_found')
  })
})

describe('M02 cross-cutting', () => {
  it('stale expectedVersion gives version_conflict and leaves the row unchanged', async () => {
    await h.ok('M02.A04', { id: ACME, name: 'Acme Inc' })
    const before = h.repos().companies.getOrThrow(ACME)
    for (const [id, extra] of [
      ['M02.A04', { name: 'X' }],
      ['M02.A05', {}],
      ['M02.A08', { userId: 'u-mgr-fay' }],
    ] as const) {
      await h.reason(id, { id: ACME, expectedVersion: 1, ...extra }, 'version_conflict')
    }
    expect(h.repos().companies.getOrThrow(ACME)).toEqual(before)
    const contact = h.repos().contacts.getOrThrow('contact-sarah-chen')
    await h.reason('M02.A07', { companyId: ACME, contactId: contact.id, expectedVersion: contact.version + 5 }, 'version_conflict')
    expect(h.repos().contacts.getOrThrow(contact.id).companyId).toBe(ACME)
  })

  it('another workspace cannot read or mutate seeded companies', async () => {
    const other = h.otherWorkspace()
    await h.reason('M02.A02', { id: ACME }, 'not_found', other)
    await h.reason('M02.A04', { id: ACME, name: 'Z' }, 'not_found', other)
    await h.reason('M02.A06', { companyId: ACME, contactId: 'contact-sarah-chen' }, 'not_found', other)
    await h.reason('M02.A09', { sourceId: CO_A, targetId: CO_B }, 'not_found', other)
    await h.reason('M02.A10', { companyId: ACME }, 'not_found', other)
    expect(await h.ok('M02.A03', { query: 'acme' }, other)).toMatchObject({ items: [], total: 0 })
    await h.ok('M02.A01', { name: 'Acme Corp', domain: 'acme.example.com' }, other) // same domain is free there
    expect(h.repos().companies.getOrThrow(ACME).name).toBe('Acme Corp')
  })

  it('company merge rolls back completely when a later step fails', async () => {
    h.db.exec("CREATE TRIGGER fail_merge BEFORE INSERT ON activity_events WHEN NEW.kind = 'company.merged' BEGIN SELECT RAISE(ABORT, 'boom'); END")
    const { stateHash } = await import('../../src/storage/stateHash.js')
    const before = stateHash(h.db)
    expect((await h.fail('M02.A09', { sourceId: CO_B, targetId: CO_A })).code).toBe('handler_error')
    expect(stateHash(h.db)).toBe(before)
  })

  it('effects: archive and merge are destructive, reads are read-only', async () => {
    const reg = await import('../../src/catalog/M02-companies.js')
    expect(Object.fromEntries(reg.default.actions.map((a) => [a.id, a.effects[0]]))).toEqual({
      'M02.A01': 'write', 'M02.A02': 'read', 'M02.A03': 'read', 'M02.A04': 'write', 'M02.A05': 'destructive',
      'M02.A06': 'write', 'M02.A07': 'write', 'M02.A08': 'write', 'M02.A09': 'destructive', 'M02.A10': 'read',
    })
  })
})

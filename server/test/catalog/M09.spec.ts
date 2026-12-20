import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => { h = await catalogHarness() })
afterEach(() => h.close())

const acme = { all: [{ field: 'companyId', op: 'eq', value: 'co-acme' }] }
const mk = (over: Record<string, unknown> = {}) => h.ok('M09.A01', { name: 'My list', module: 'contacts', filter: acme, ...over })

describe('M09 smart lists', () => {
  it('M09.A01 smoke: creates a list that reads back unchanged', async () => {
    const out = await mk()
    expect(out).toMatchObject({ name: 'My list', module: 'contacts', filter: acme, version: 1 })
    expect(h.repos().smartLists.get(out.id)).toMatchObject({ name: 'My list', filterJson: JSON.stringify(acme) })
  })
  it('M09.A01 invalid: rejects bad module, unknown key and bad op; domain failures typed', async () => {
    await h.invalid('M09.A01', { name: 'x', module: 'nope', filter: acme }, 'module')
    await h.invalid('M09.A01', { name: '', module: 'contacts', filter: acme }, 'name')
    await h.invalid('M09.A01', { name: 'x', module: 'contacts', filter: { all: [{ field: 'a', op: 'like' }] } }, 'filter.all.0.op')
    await h.reason('M09.A01', { name: 'x', module: 'contacts', filter: { all: [{ field: 'password', op: 'eq', value: 'a' }] } }, 'invalid_input')
    const e = await h.reason('M09.A01', { name: 'Active contacts with Acme', module: 'contacts', filter: acme }, 'duplicate')
    expect(e.message).toContain('sl-acme-contacts')
  })

  it('M09.A02 smoke: gets a seeded list with its parsed filter', async () => {
    const out = await h.ok('M09.A02', { id: 'sl-overdue-tasks' })
    expect(out).toMatchObject({ module: 'tasks', name: 'Overdue open tasks' })
    expect(out.filter.all).toHaveLength(2)
  })
  it('M09.A02 invalid: bad id, unknown id is not_found, other workspace is not_found', async () => {
    await h.invalid('M09.A02', { id: 'bad id!' }, 'id')
    await h.reason('M09.A02', { id: 'sl-missing' }, 'not_found')
    await h.reason('M09.A02', { id: 'sl-acme-contacts' }, 'not_found', h.otherWorkspace())
  })

  it('M09.A03 smoke: lists seeded lists, filters by module, empty result is not an error', async () => {
    const all = await h.ok('M09.A03', {})
    expect(all.items.map((i: { id: string }) => i.id).sort()).toEqual([...F.smartLists].sort())
    const tasks = await h.ok('M09.A03', { module: 'tasks' })
    expect(tasks.items).toHaveLength(1)
    const none = await h.ok('M09.A03', { module: 'leads' })
    expect(none).toMatchObject({ items: [], total: 0, nextOffset: null })
    expect((await h.ok('M09.A03', { query: 'OPEN', limit: 1 })).total).toBe(2)
  })
  it('M09.A03 invalid: limit above 100 and bad module', async () => {
    await h.invalid('M09.A03', { limit: 101 }, 'limit')
    await h.invalid('M09.A03', { module: 'x' }, 'module')
  })

  it('M09.A04 smoke: renames and bumps the version', async () => {
    const out = await h.ok('M09.A04', { id: 'sl-acme-contacts', name: 'Acme people' })
    expect(out).toMatchObject({ name: 'Acme people', version: 2 })
    expect(h.repos().smartLists.getOrThrow('sl-acme-contacts').name).toBe('Acme people')
  })
  it('M09.A04 invalid: empty name; duplicate name; stale version leaves the row unchanged', async () => {
    await h.invalid('M09.A04', { id: 'sl-acme-contacts', name: '' }, 'name')
    await h.reason('M09.A04', { id: 'sl-acme-contacts', name: 'Overdue open tasks' }, 'duplicate')
    const e = await h.reason('M09.A04', { id: 'sl-acme-contacts', name: 'New', expectedVersion: 5 }, 'version_conflict')
    expect(e.message).toContain('expected 5, current 1')
    expect(h.repos().smartLists.getOrThrow('sl-acme-contacts').name).toBe('Active contacts with Acme')
    await h.reason('M09.A04', { id: 'sl-nope', name: 'n' }, 'not_found')
  })

  it('M09.A05 smoke: new rules change the preview', async () => {
    const out = await h.ok('M09.A05', { id: 'sl-acme-contacts', filter: { all: [{ field: 'companyId', op: 'eq', value: 'co-northwind' }] } })
    expect(out.version).toBe(2)
    const prev = await h.ok('M09.A06', { id: 'sl-acme-contacts' })
    expect(prev.items.map((i: { id: string }) => i.id)).toEqual(['contact-sarah-okafor'])
  })
  it('M09.A05 invalid: missing filter, bad field for the list module, stale version', async () => {
    await h.invalid('M09.A05', { id: 'sl-acme-contacts' }, 'filter')
    await h.reason('M09.A05', { id: 'sl-acme-contacts', filter: { all: [{ field: 'status', op: 'eq', value: 'open' }] } }, 'invalid_input')
    await h.reason('M09.A05', { id: 'sl-acme-contacts', filter: acme, expectedVersion: 9 }, 'version_conflict')
  })

  it('M09.A06 smoke: the three seeded lists match the seeded records', async () => {
    const ids = async (id: string) => (await h.ok('M09.A06', { id })).items.map((i: { id: string }) => i.id).sort()
    expect(await ids('sl-acme-contacts')).toEqual(['contact-dup-whitfield-a', 'contact-sarah-chen'])
    expect(await ids('sl-open-opps-5k')).toEqual(['opp-chen-acme', 'opp-initech-renewal', 'opp-okafor-northwind'])
    expect(await ids('sl-overdue-tasks')).toEqual(['task-chen-call'])
    const page = await h.ok('M09.A06', { id: 'sl-open-opps-5k', limit: 2 })
    expect(page).toMatchObject({ total: 3, nextOffset: 2, module: 'opportunities' })
  })
  it('M09.A06 invalid: bad limit, unknown list; merged-away contacts are excluded; stale filter is invalid_state', async () => {
    await h.invalid('M09.A06', { id: 'sl-acme-contacts', limit: 0 }, 'limit')
    await h.reason('M09.A06', { id: 'nope' }, 'not_found')
    h.db.run("UPDATE contacts SET merged_into_id = 'contact-sarah-chen' WHERE id = 'contact-dup-whitfield-a'")
    const prev = await h.ok('M09.A06', { id: 'sl-acme-contacts' })
    expect(prev.items.map((i: { id: string }) => i.id)).toEqual(['contact-sarah-chen'])
    h.db.run("UPDATE smart_lists SET filter_json = '{\"all\":[{\"field\":\"gone\",\"op\":\"eq\",\"value\":1}]}' WHERE id = 'sl-acme-contacts'")
    await h.reason('M09.A06', { id: 'sl-acme-contacts' }, 'invalid_state')
  })

  it('M09.A07 smoke: counts match the preview totals', async () => {
    expect(await h.ok('M09.A07', { id: 'sl-open-opps-5k' })).toEqual({ id: 'sl-open-opps-5k', module: 'opportunities', count: 3 })
    expect((await h.ok('M09.A07', { id: 'sl-overdue-tasks' })).count).toBe(1)
  })
  it('M09.A07 invalid: bad id, unknown list, other workspace sees nothing', async () => {
    await h.invalid('M09.A07', {}, 'id')
    await h.reason('M09.A07', { id: 'nope' }, 'not_found')
    await h.reason('M09.A07', { id: 'sl-open-opps-5k' }, 'not_found', h.otherWorkspace())
  })

  it('M09.A08 smoke: exports deterministic columns and rows', async () => {
    const out = await h.ok('M09.A08', { id: 'sl-overdue-tasks' })
    expect(out).toMatchObject({ module: 'tasks', total: 1, truncated: false })
    expect(out.columns[0]).toBe('id')
    const col = (n: string) => out.columns.indexOf(n)
    expect(out.rows[0][0]).toBe('task-chen-call')
    expect(out.rows[0][col('dueDate')]).toBe('2026-01-02')
    expect(out).toEqual(await h.ok('M09.A08', { id: 'sl-overdue-tasks' }))
    const contacts = await h.ok('M09.A08', { id: 'sl-acme-contacts' })
    expect(contacts.rows[0][contacts.columns.indexOf('archived')]).toBe(false)
  })
  it('M09.A08 invalid: missing id and unknown list; export caps at 1000 rows', async () => {
    await h.invalid('M09.A08', {}, 'id')
    await h.reason('M09.A08', { id: 'nope' }, 'not_found')
    const created = await h.ok('M09.A01', { name: 'All tasks', module: 'tasks', filter: { all: [{ field: 'title', op: 'contains', value: '' }] } })
    for (let i = 0; i < 1005; i++) {
      h.db.run("INSERT INTO tasks (id, workspace_id, version, created_at, updated_at, title, status) VALUES (?, 'default', 1, 'x', 'x', 'bulk', 'open')", `bulk-${i}`)
    }
    const out = await h.ok('M09.A08', { id: created.id })
    expect(out.rows).toHaveLength(1000)
    expect(out).toMatchObject({ truncated: true })
    expect(out.total).toBeGreaterThan(1005)
  })

  it('M09.A09 smoke: duplicates with a (copy) suffix, numbering on collision', async () => {
    const a = await h.ok('M09.A09', { id: 'sl-acme-contacts' })
    expect(a.name).toBe('Active contacts with Acme (copy)')
    const b = await h.ok('M09.A09', { id: 'sl-acme-contacts' })
    expect(b.name).toBe('Active contacts with Acme (copy 2)')
    expect(h.repos().smartLists.getOrThrow(b.id)).toMatchObject({ module: 'contacts', filterJson: h.repos().smartLists.getOrThrow('sl-acme-contacts').filterJson })
  })
  it('M09.A09 invalid: bad id and unknown list', async () => {
    await h.invalid('M09.A09', { id: '' }, 'id')
    await h.reason('M09.A09', { id: 'nope' }, 'not_found')
  })

  it('M09.A10 smoke: deletes the list only, records stay', async () => {
    expect(await h.ok('M09.A10', { id: 'sl-acme-contacts' })).toEqual({ id: 'sl-acme-contacts', deleted: true })
    expect(h.repos().smartLists.get('sl-acme-contacts')).toBeUndefined()
    expect(h.repos().contacts.get('contact-sarah-chen')).toBeDefined()
    await h.reason('M09.A02', { id: 'sl-acme-contacts' }, 'not_found')
  })
  it('M09.A10 invalid: bad id, unknown id, stale version keeps the row; effects are destructive', async () => {
    await h.invalid('M09.A10', { id: 'x y' }, 'id')
    await h.reason('M09.A10', { id: 'nope' }, 'not_found')
    await h.reason('M09.A10', { id: 'sl-acme-contacts', expectedVersion: 3 }, 'version_conflict')
    expect(h.repos().smartLists.get('sl-acme-contacts')).toBeDefined()
    const e = await h.dispatcher.dispatch('M09.A10', { id: 'sl-overdue-tasks' }, h.ctx())
    expect(e.meta.effects).toEqual(['destructive'])
  })
})

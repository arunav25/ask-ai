import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M46 business listings', () => {
  it('M46.A01 creates an unpublished listing with sorted, unique categories', async () => {
    const l = await h.ok('M46.A01', { name: 'Depot', phone: '+1 555 0123', categories: ['b', 'a', 'a'] })
    expect(l).toMatchObject({ syncStatus: 'not_published', categories: ['a', 'b'], address: null })
    expect(h.repos().listings.get(l.id)?.name).toBe('Depot')
  })
  it('M46.A01 rejects blank names and bad phones', async () => {
    await h.invalid('M46.A01', { name: '' }, 'name')
    await h.invalid('M46.A01', { name: 'x', phone: 'abc' }, 'phone')
    await h.invalid('M46.A01', { name: 'x', categories: Array(11).fill('c') }, 'categories')
  })

  it('M46.A02 returns parsed hours, categories and missing fields', async () => {
    const m = await h.ok('M46.A02', { listingId: 'lst-main' })
    expect(m.hours).toHaveLength(2)
    expect(m).toMatchObject({ categories: ['Software', 'Training'], missingFields: [] })
    expect((await h.ok('M46.A02', { listingId: 'lst-new' })).missingFields).toEqual(['phone'])
  })
  it('M46.A02 rejects unknown listings', async () => {
    await h.reason('M46.A02', { listingId: 'nope' }, 'not_found')
    await h.invalid('M46.A02', {}, 'listingId')
  })

  it('M46.A03 filters by status and name, and an empty match is not an error', async () => {
    expect((await h.ok('M46.A03', { syncStatus: 'synced' })).items.map((i: { id: string }) => i.id)).toEqual(['lst-main'])
    expect((await h.ok('M46.A03', { query: 'branch' })).total).toBe(1)
    expect(await h.ok('M46.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M46.A03', {})).total).toBe(3)
  })
  it('M46.A03 validates filters', async () => {
    await h.invalid('M46.A03', { syncStatus: 'live' }, 'syncStatus')
    await h.invalid('M46.A03', { query: '' }, 'query')
  })

  it('M46.A04 renames a listing and marks a synced one out of date', async () => {
    const l = await h.ok('M46.A04', { listingId: 'lst-main', name: 'HQ', expectedVersion: 1 })
    expect(l).toMatchObject({ name: 'HQ', syncStatus: 'out_of_date', version: 2 })
    expect(h.repos().listings.get('lst-main')?.syncStatus).toBe('out_of_date')
    expect((await h.ok('M46.A04', { listingId: 'lst-new', name: 'Pop' })).syncStatus).toBe('not_published')
  })
  it('M46.A04 rejects stale versions, unknown listings and blank names', async () => {
    await h.reason('M46.A04', { listingId: 'lst-main', name: 'x', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M46.A04', { listingId: 'nope', name: 'x' }, 'not_found')
    await h.invalid('M46.A04', { listingId: 'lst-main', name: ' ' }, 'name')
  })

  it('M46.A05 updates the address', async () => {
    expect((await h.ok('M46.A05', { listingId: 'lst-branch', address: '1 New Rd' })).address).toBe('1 New Rd')
    expect(h.repos().listings.get('lst-branch')?.address).toBe('1 New Rd')
  })
  it('M46.A05 rejects bad input, stale versions and unknown listings', async () => {
    await h.invalid('M46.A05', { listingId: 'lst-branch', address: '' }, 'address')
    await h.reason('M46.A05', { listingId: 'lst-branch', address: 'x', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M46.A05', { listingId: 'nope', address: 'x' }, 'not_found')
  })

  it('M46.A06 updates the phone', async () => {
    expect((await h.ok('M46.A06', { listingId: 'lst-new', phone: '+15550199' })).phone).toBe('+15550199')
    expect((await h.ok('M46.A02', { listingId: 'lst-new' })).missingFields).toEqual([])
  })
  it('M46.A06 rejects malformed phones, stale versions and unknown listings', async () => {
    await h.invalid('M46.A06', { listingId: 'lst-new', phone: 'call me' }, 'phone')
    await h.reason('M46.A06', { listingId: 'lst-new', phone: '+15550199', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M46.A06', { listingId: 'nope', phone: '+15550199' }, 'not_found')
  })

  it('M46.A07 sets weekly hours', async () => {
    const l = await h.ok('M46.A07', { listingId: 'lst-branch', hours: [{ day: 'mon', open: '08:00', close: '12:30' }, { day: 'tue', closed: true }] })
    expect(l.hours).toEqual([{ day: 'mon', open: '08:00', close: '12:30' }, { day: 'tue', closed: true }])
    expect(JSON.parse(h.repos().listings.getOrThrow('lst-branch').hoursJson)).toHaveLength(2)
  })
  it('M46.A07 rejects bad times, duplicate days and equal open and close', async () => {
    await h.invalid('M46.A07', { listingId: 'lst-branch', hours: [{ day: 'mon', open: '17:00', close: '09:00' }] }, 'hours.0.close')
    await h.invalid('M46.A07', { listingId: 'lst-branch', hours: [{ day: 'mon', closed: true }, { day: 'mon', closed: true }] }, 'hours.1.day')
    await h.invalid('M46.A07', { listingId: 'lst-branch', hours: [{ day: 'mon', open: '9am', close: '10:00' }] }, 'hours.0.open')
    await h.reason('M46.A07', { listingId: 'nope', hours: [] }, 'not_found')
    await h.reason('M46.A07', { listingId: 'lst-branch', hours: [], expectedVersion: 9 }, 'version_conflict')
  })

  it('M46.A08 sets sorted unique categories', async () => {
    const l = await h.ok('M46.A08', { listingId: 'lst-new', categories: ['Zoo', 'Bank', 'Bank'] })
    expect(l.categories).toEqual(['Bank', 'Zoo'])
    expect(JSON.parse(h.repos().listings.getOrThrow('lst-new').categoriesJson)).toEqual(['Bank', 'Zoo'])
  })
  it('M46.A08 rejects empty lists, long names and unknown listings', async () => {
    await h.invalid('M46.A08', { listingId: 'lst-new', categories: [] }, 'categories')
    await h.invalid('M46.A08', { listingId: 'lst-new', categories: ['x'.repeat(61)] }, 'categories.0')
    await h.reason('M46.A08', { listingId: 'nope', categories: ['a'] }, 'not_found')
    await h.reason('M46.A08', { listingId: 'lst-new', categories: ['a'], expectedVersion: 5 }, 'version_conflict')
  })

  it('M46.A09 publishes a complete listing to the simulated directory', async () => {
    const r = await h.ok('M46.A09', { listingId: 'lst-branch' })
    expect(r).toEqual({ listingId: 'lst-branch', version: 2, syncStatus: 'synced', lastSyncedAt: rel(0), directoryRef: 'sim-dir-lst-branch' })
    expect(await h.ok('M46.A10', { listingId: 'lst-branch' })).toMatchObject({ syncStatus: 'synced', pendingChanges: false })
  })
  it('M46.A09 refuses an incomplete profile until the phone is set', async () => {
    await h.reason('M46.A09', { listingId: 'lst-new' }, 'invalid_state')
    expect(h.repos().listings.get('lst-new')?.syncStatus).toBe('not_published')
    await h.ok('M46.A06', { listingId: 'lst-new', phone: '+15550199' })
    expect((await h.ok('M46.A09', { listingId: 'lst-new' })).syncStatus).toBe('synced')
    await h.reason('M46.A09', { listingId: 'nope' }, 'not_found')
    await h.reason('M46.A09', { listingId: 'lst-branch', expectedVersion: 4 }, 'version_conflict')
  })

  it('M46.A10 reports sync state, missing fields and pending changes', async () => {
    expect(await h.ok('M46.A10', { listingId: 'lst-new' })).toEqual({ syncStatus: 'not_published', lastSyncedAt: null, missingFields: ['phone'], pendingChanges: true })
    expect(await h.ok('M46.A10', { listingId: 'lst-main' })).toMatchObject({ syncStatus: 'synced', pendingChanges: false })
    await h.ok('M46.A05', { listingId: 'lst-main', address: '2 Other St' })
    expect((await h.ok('M46.A10', { listingId: 'lst-main' })).pendingChanges).toBe(true)
  })
  it('M46.A10 rejects unknown listings', async () => {
    await h.reason('M46.A10', { listingId: 'nope' }, 'not_found')
    await h.invalid('M46.A10', {}, 'listingId')
  })
})

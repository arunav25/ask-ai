import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M23 Booking Pages', () => {
  const h = useHarness()
  const c = coverage('M23', h)
  const create = (over: Record<string, unknown> = {}) => h.ok('M23.A01', { slug: 'new-page', title: 'New page', ...over })
  const get = (pageId: string) => h.ok('M23.A02', { pageId })

  c.smoke('M23.A01', 'creates a draft page that M23.A02 reads back', async () => {
    const p = await create({ calendarId: 'cal-support', body: 'Hello', redirectUrl: 'https://example.test/done' })
    expect(p).toMatchObject({ status: 'draft', version: 1, slug: 'new-page', calendarId: 'cal-support', redirectUrl: 'https://example.test/done' })
    expect(await get(p.id)).toMatchObject({ body: 'Hello', calendarName: 'Support sessions', intakeFields: [] })
  })
  c.invalid('M23.A01', 'uppercase slug', { slug: 'Bad Slug', title: 'T' }, 'slug')
  it('M23.A01 rejects duplicate slugs, archived and unknown calendars and unsafe URLs', async () => {
    expect(reason(await h.fail('M23.A01', { slug: 'discovery-call', title: 'T' }))).toBe('conflict')
    expect(reason(await h.fail('M23.A01', { slug: 'x1', title: 'T', calendarId: 'cal-legacy' }))).toBe('invalid_state')
    expect(reason(await h.fail('M23.A01', { slug: 'x1', title: 'T', calendarId: 'nope' }))).toBe('not_found')
    for (const redirectUrl of ['javascript:alert(1)', 'ftp://example.test/x', 'https://user:pw@example.test/', 'not a url']) {
      expect(reason(await h.fail('M23.A01', { slug: 'x1', title: 'T', redirectUrl }))).toBe('validation_failed')
    }
  })

  c.smoke('M23.A02', 'gets a seeded page by id and by slug with parsed intake fields', async () => {
    const byId = await get('bp-discovery')
    expect(byId).toMatchObject({ slug: 'discovery-call', status: 'published', calendarName: 'Sales intro calls' })
    expect(byId.intakeFields).toHaveLength(2)
    expect(byId.intakeFields[1]).toMatchObject({ key: 'topic', type: 'select', options: ['Pricing', 'Demo', 'Support'] })
    expect((await h.ok('M23.A02', { slug: 'discovery-call' })).id).toBe('bp-discovery')
  })
  c.invalid('M23.A02', 'neither id nor slug', {}, 'pageId')
  it('M23.A02 rejects both selectors and unknown pages', async () => {
    expect((await h.fail('M23.A02', { pageId: 'a', slug: 'b' })).code).toBe('input_invalid')
    expect(reason(await h.fail('M23.A02', { pageId: 'nope' }))).toBe('not_found')
    expect(reason(await h.fail('M23.A02', { slug: 'nope' }))).toBe('not_found')
    expect((await h.run('M23.A02', { pageId: 'bp-discovery' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M23.A03', 'lists and filters pages; an empty filter is an empty page', async () => {
    expect((await h.ok('M23.A03', {})).items.map((x: { id: string }) => x.id).sort()).toEqual(['bp-discovery', 'bp-draft', 'bp-retired'])
    expect((await h.ok('M23.A03', { status: 'draft' })).items.map((x: { id: string }) => x.id)).toEqual(['bp-draft'])
    expect((await h.ok('M23.A03', { calendarId: 'cal-legacy' })).items.map((x: { id: string }) => x.id)).toEqual(['bp-retired'])
    expect(await h.ok('M23.A03', { calendarId: 'cal-support' })).toMatchObject({ items: [], total: 0 })
  })
  c.invalid('M23.A03', 'unknown status', { status: 'live' }, 'status')

  c.smoke('M23.A04', 'edits the title, body and slug of a draft', async () => {
    const u = await h.ok('M23.A04', { pageId: 'bp-draft', expectedVersion: 1, title: 'Support', body: 'Text', slug: 'support-new' })
    expect(u).toMatchObject({ title: 'Support', slug: 'support-new', version: 2 })
    expect(await get('bp-draft')).toMatchObject({ body: 'Text', title: 'Support' })
  })
  c.invalid('M23.A04', 'no change', { pageId: 'a', expectedVersion: 1 }, 'title')
  it('M23.A04 locks the slug while published and rejects duplicates and stale versions', async () => {
    expect(reason(await h.fail('M23.A04', { pageId: 'bp-discovery', expectedVersion: 1, slug: 'other' }))).toBe('invalid_state')
    expect((await h.ok('M23.A04', { pageId: 'bp-discovery', expectedVersion: 1, title: 'Renamed' })).version).toBe(2)
    expect(reason(await h.fail('M23.A04', { pageId: 'bp-draft', expectedVersion: 1, slug: 'discovery-call' }))).toBe('conflict')
    expect(reason(await h.fail('M23.A04', { pageId: 'bp-draft', expectedVersion: 5, title: 'x' }))).toBe('version_conflict')
    expect(reason(await h.fail('M23.A04', { pageId: 'nope', expectedVersion: 1, title: 'x' }))).toBe('not_found')
  })

  c.smoke('M23.A05', 'links an active calendar', async () => {
    expect(await h.ok('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: 'cal-support' })).toMatchObject({ calendarId: 'cal-support', version: 2 })
    expect((await get('bp-draft')).calendarName).toBe('Support sessions')
  })
  c.invalid('M23.A05', 'missing calendar', { pageId: 'a', expectedVersion: 1 }, 'calendarId')
  it('M23.A05 rejects archived and unknown calendars', async () => {
    expect(reason(await h.fail('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: 'cal-legacy' }))).toBe('invalid_state')
    expect(reason(await h.fail('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: 'nope' }))).toBe('not_found')
  })

  c.smoke('M23.A06', 'replaces intake fields', async () => {
    const fields = [{ key: 'name', label: 'Your name', type: 'text', required: true }, { key: 'size', label: 'Team size', type: 'select', options: ['1-5', '6+'] }]
    const r = await h.ok('M23.A06', { pageId: 'bp-draft', expectedVersion: 1, fields })
    expect(r).toMatchObject({ version: 2, fields: [{ key: 'name', required: true }, { key: 'size', required: false, options: ['1-5', '6+'] }] })
    expect((await get('bp-draft')).intakeFields).toHaveLength(2)
    expect((await h.ok('M23.A06', { pageId: 'bp-draft', expectedVersion: 2, fields: [] })).fields).toEqual([])
  })
  c.invalid('M23.A06', 'unknown field type', { pageId: 'a', expectedVersion: 1, fields: [{ key: 'k', label: 'L', type: 'file' }] }, 'fields.0.type')
  it('M23.A06 rejects duplicate keys, select without options and too many fields', async () => {
    const dup = await h.fail('M23.A06', { pageId: 'bp-draft', expectedVersion: 1, fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'B', type: 'text' }] })
    expect(reason(dup)).toBe('validation_failed')
    expect(reason(await h.fail('M23.A06', { pageId: 'bp-draft', expectedVersion: 1, fields: [{ key: 'a', label: 'A', type: 'select' }] }))).toBe('validation_failed')
    const many = Array.from({ length: 21 }, (_, n) => ({ key: `f${n}`, label: 'F', type: 'text' }))
    expect((await h.fail('M23.A06', { pageId: 'bp-draft', expectedVersion: 1, fields: many })).code).toBe('input_invalid')
  })

  c.smoke('M23.A07', 'sets the confirmation message', async () => {
    expect((await h.ok('M23.A07', { pageId: 'bp-draft', expectedVersion: 1, message: 'See you soon.' })).confirmationMessage).toBe('See you soon.')
    expect((await get('bp-draft')).confirmationMessage).toBe('See you soon.')
  })
  c.invalid('M23.A07', 'too long', { pageId: 'a', expectedVersion: 1, message: 'x'.repeat(501) }, 'message')
  it('M23.A07 stale version conflicts', async () => {
    expect(reason(await h.fail('M23.A07', { pageId: 'bp-draft', expectedVersion: 2, message: 'x' }))).toBe('version_conflict')
  })

  c.smoke('M23.A08', 'sets and clears the redirect URL', async () => {
    expect((await h.ok('M23.A08', { pageId: 'bp-draft', expectedVersion: 1, url: 'https://example.test/next' })).redirectUrl).toBe('https://example.test/next')
    expect((await h.ok('M23.A08', { pageId: 'bp-draft', expectedVersion: 2, url: null })).redirectUrl).toBeNull()
    expect((await get('bp-draft')).redirectUrl).toBeNull()
  })
  c.invalid('M23.A08', 'url missing', { pageId: 'a', expectedVersion: 1 }, 'url')
  it('M23.A08 rejects scripts and credentials', async () => {
    expect(reason(await h.fail('M23.A08', { pageId: 'bp-draft', expectedVersion: 1, url: 'javascript:alert(1)' }))).toBe('validation_failed')
    expect(reason(await h.fail('M23.A08', { pageId: 'bp-draft', expectedVersion: 1, url: 'https://a:b@example.test' }))).toBe('validation_failed')
  })

  c.smoke('M23.A09', 'publishes a page with an active calendar and weekly hours', async () => {
    await h.ok('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: 'cal-support' })
    const p = await h.ok('M23.A09', { pageId: 'bp-draft', expectedVersion: 2 })
    expect(p).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect((await get('bp-draft')).status).toBe('published')
  })
  c.invalid('M23.A09', 'missing version', { pageId: 'a' }, 'expectedVersion')
  it('M23.A09 needs a calendar with hours, an active calendar, and is not repeatable', async () => {
    expect(reason(await h.fail('M23.A09', { pageId: 'bp-draft', expectedVersion: 1 }))).toBe('precondition_failed')
    const k = await h.ok('M20.A01', { name: 'Empty', timezone: 'UTC', hostUserId: 'u-rep-ben' })
    const p = await h.ok('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: k.id })
    expect((await h.fail('M23.A09', { pageId: 'bp-draft', expectedVersion: p.version })).message).toContain('weekly working hours')
    expect(reason(await h.fail('M23.A09', { pageId: 'bp-discovery', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M23.A09', { pageId: 'bp-retired', expectedVersion: 1 }))).toBe('precondition_failed') // its calendar is archived
  })

  c.smoke('M23.A10', 'unpublishes a published page', async () => {
    expect(await h.ok('M23.A10', { pageId: 'bp-discovery', expectedVersion: 1 })).toMatchObject({ status: 'unpublished' })
    expect((await get('bp-discovery')).status).toBe('unpublished')
  })
  c.invalid('M23.A10', 'missing id', { expectedVersion: 1 }, 'pageId')
  it('M23.A10 refuses pages that are not published', async () => {
    expect(reason(await h.fail('M23.A10', { pageId: 'bp-draft', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M23.A10', { pageId: 'bp-retired', expectedVersion: 1 }))).toBe('invalid_state')
  })

  c.complete()
})

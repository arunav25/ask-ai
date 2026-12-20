import { beforeEach, describe, expect, it } from 'vitest'
import { guardInvalidCoverage, plainHarness, type PlainHarness } from './harness.js'

let h: PlainHarness
beforeEach(() => {
  h = plainHarness()
})

describe('M35 websites', () => {
  it('M35.A01 creates a draft website', async () => {
    const out = await h.ok('M35.A01', { name: 'New Site', domain: 'New.Example.com', ownerId: 'u-rep-ben' })
    expect(out).toMatchObject({ status: 'draft', domain: 'new.example.com', ownerId: 'u-rep-ben', navigation: [] })
    expect(h.row('SELECT name, status FROM websites WHERE id = ?', out.id)).toEqual({ name: 'New Site', status: 'draft' })
  })
  it('M35.A01 rejects bad input, duplicate domains and unknown owners', async () => {
    expect((await h.fail('M35.A01', { name: 'x', domain: 'not a host' })).issues?.map((i) => i.path)).toContain('domain')
    expect((await h.fail('M35.A01', { name: 'x', domain: 'www.acme.example.com' })).reason).toBe('conflict')
    expect((await h.fail('M35.A01', { name: 'x', domain: 'a.example.com', ownerId: 'u-nobody' })).reason).toBe('not_found')
  })

  it('M35.A02 returns settings with pages and the home page joined to its landing page', async () => {
    const out = await h.ok('M35.A02', { websiteId: 'site-main' })
    expect(out.pages).toHaveLength(2)
    expect(out.homePage).toMatchObject({ id: 'sp-main-home', path: '/' })
    expect(out.pages.find((p: { id: string }) => p.id === 'sp-main-home')).toMatchObject({ landingPageTitle: 'Home', landingPageStatus: 'published' })
    expect(out.navigation).toHaveLength(2)
  })
  it('M35.A02 reports not found and invalid input', async () => {
    expect((await h.fail('M35.A02', { websiteId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M35.A02', {})).issues?.[0]?.path).toBe('websiteId')
  })

  it('M35.A03 lists websites, filters by status and returns an empty list', async () => {
    const all = await h.ok('M35.A03', {})
    expect(all.total).toBe(2)
    expect(all.websites.find((w: { id: string }) => w.id === 'site-main').pageCount).toBe(2)
    expect((await h.ok('M35.A03', { status: 'published' })).websites.map((w: { id: string }) => w.id)).toEqual(['site-main'])
    expect(await h.ok('M35.A03', { status: 'unpublished' })).toEqual({ websites: [], total: 0 })
  })
  it('M35.A03 rejects a bad limit', async () => {
    expect((await h.fail('M35.A03', { limit: 0 })).issues?.[0]?.path).toBe('limit')
  })

  it('M35.A04 renames a website and bumps the version', async () => {
    const out = await h.ok('M35.A04', { websiteId: 'site-micro', name: 'Renamed' })
    expect(out.version).toBe(2)
    expect(h.row('SELECT name, version FROM websites WHERE id = ?', 'site-micro')).toEqual({ name: 'Renamed', version: 2 })
  })
  it('M35.A04 raises a version conflict on a stale token and rejects empty names', async () => {
    await h.ok('M35.A04', { websiteId: 'site-micro', name: 'First' })
    const e = await h.fail('M35.A04', { websiteId: 'site-micro', name: 'Second', expectedVersion: 1 })
    expect(e.reason).toBe('version_conflict')
    expect(h.row('SELECT name FROM websites WHERE id = ?', 'site-micro')?.name).toBe('First')
    expect((await h.fail('M35.A04', { websiteId: 'site-micro', name: '' })).issues?.[0]?.path).toBe('name')
    expect((await h.fail('M35.A04', { websiteId: 'nope', name: 'x' })).reason).toBe('not_found')
  })

  it('M35.A05 adds a page backed by a landing page', async () => {
    const out = await h.ok('M35.A05', { websiteId: 'site-main', title: 'Promo', path: '/promo', landingPageId: 'lp-spring-promo' })
    expect(h.row('SELECT path, landing_page_id FROM site_pages WHERE id = ?', out.id)).toEqual({ path: '/promo', landing_page_id: 'lp-spring-promo' })
  })
  it('M35.A05 rejects bad paths, duplicate paths and unknown landing pages', async () => {
    expect((await h.fail('M35.A05', { websiteId: 'site-main', title: 'x', path: 'nope' })).issues?.[0]?.path).toBe('path')
    expect((await h.fail('M35.A05', { websiteId: 'site-main', title: 'x', path: '/pricing' })).reason).toBe('conflict')
    expect((await h.fail('M35.A05', { websiteId: 'site-main', title: 'x', path: '/x', landingPageId: 'lp-nope' })).reason).toBe('not_found')
    expect((await h.fail('M35.A05', { websiteId: 'nope', title: 'x', path: '/x' })).reason).toBe('not_found')
  })

  it('M35.A06 sets the home page', async () => {
    await h.ok('M35.A06', { websiteId: 'site-micro', pageId: 'sp-micro-landing' })
    expect(h.row('SELECT home_page_id FROM websites WHERE id = ?', 'site-micro')?.home_page_id).toBe('sp-micro-landing')
  })
  it('M35.A06 rejects a page of another website and a missing pageId', async () => {
    expect((await h.fail('M35.A06', { websiteId: 'site-micro', pageId: 'sp-main-home' })).reason).toBe('invalid_input')
    expect((await h.fail('M35.A06', { websiteId: 'site-micro', pageId: 'sp-nope' })).reason).toBe('not_found')
    expect((await h.fail('M35.A06', { websiteId: 'site-micro' })).issues?.[0]?.path).toBe('pageId')
  })

  it('M35.A07 replaces the navigation', async () => {
    await h.ok('M35.A07', { websiteId: 'site-main', items: [{ label: 'Prices', path: '/pricing' }] })
    expect(JSON.parse(h.row('SELECT navigation FROM websites WHERE id = ?', 'site-main')?.navigation)).toEqual([{ label: 'Prices', path: '/pricing' }])
  })
  it('M35.A07 rejects links to missing pages and bad items', async () => {
    const e = await h.fail('M35.A07', { websiteId: 'site-main', items: [{ label: 'Ghost', path: '/ghost' }] })
    expect(e).toMatchObject({ reason: 'invalid_input' })
    expect((await h.fail('M35.A07', { websiteId: 'site-main', items: [{ label: '', path: '/' }] })).issues?.[0]?.path).toBe('items.0.label')
  })

  it('M35.A08 sets and clears SEO defaults', async () => {
    await h.ok('M35.A08', { websiteId: 'site-micro', seoTitle: 'T', seoDescription: 'D' })
    expect(h.row('SELECT seo_title, seo_description FROM websites WHERE id = ?', 'site-micro')).toEqual({ seo_title: 'T', seo_description: 'D' })
    await h.ok('M35.A08', { websiteId: 'site-micro', seoTitle: null })
    expect(h.row('SELECT seo_title, seo_description FROM websites WHERE id = ?', 'site-micro')).toEqual({ seo_title: null, seo_description: 'D' })
  })
  it('M35.A08 needs a field and limits length', async () => {
    expect((await h.fail('M35.A08', { websiteId: 'site-micro' })).code).toBe('input_invalid')
    expect((await h.fail('M35.A08', { websiteId: 'site-micro', seoDescription: 'x'.repeat(161) })).issues?.[0]?.path).toBe('seoDescription')
  })

  it('M35.A09 publishes once a home page exists (simulated)', async () => {
    expect((await h.fail('M35.A09', { websiteId: 'site-micro' })).reason).toBe('not_publishable')
    await h.ok('M35.A06', { websiteId: 'site-micro', pageId: 'sp-micro-landing' })
    const out = await h.ok('M35.A09', { websiteId: 'site-micro' })
    expect(out).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.row('SELECT status FROM websites WHERE id = ?', 'site-micro')?.status).toBe('published')
  })
  it('M35.A09 rejects an already published site and unknown ids', async () => {
    expect((await h.fail('M35.A09', { websiteId: 'site-main' })).reason).toBe('already_published')
    expect((await h.fail('M35.A09', { websiteId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M35.A09', { websiteId: 'site-main', expectedVersion: 0 })).issues?.[0]?.path).toBe('expectedVersion')
  })

  it('M35.A10 unpublishes a published website', async () => {
    await h.ok('M35.A10', { websiteId: 'site-main' })
    expect(h.row('SELECT status FROM websites WHERE id = ?', 'site-main')?.status).toBe('unpublished')
  })
  it('M35.A10 rejects a site that is not published', async () => {
    expect((await h.fail('M35.A10', { websiteId: 'site-micro' })).reason).toBe('not_published')
    expect((await h.fail('M35.A10', {})).code).toBe('input_invalid')
  })

  it('does not see websites of another workspace', async () => {
    const other = plainHarness('other')
    expect((await other.fail('M35.A02', { websiteId: 'site-main' })).reason).toBe('not_found')
    expect((await other.ok('M35.A03', {})).total).toBe(0)
  })
  guardInvalidCoverage('M35')
})

import { beforeEach, describe, expect, it } from 'vitest'
import { guardInvalidCoverage, plainHarness, type PlainHarness } from './harness.js'

let h: PlainHarness
beforeEach(() => {
  h = plainHarness()
})
const sectionIds = (pageId: string): string[] => h.db.all<{ id: string }>('SELECT id FROM landing_page_sections WHERE page_id = ? ORDER BY position', pageId).map((r) => r.id)

describe('M37 landing pages', () => {
  it('M37.A01 creates a draft page with an attached form', async () => {
    const out = await h.ok('M37.A01', { title: 'Offer', slug: 'offer', headline: 'Hello', formId: 'form-contact-us' })
    expect(h.row('SELECT status, form_id FROM landing_pages WHERE id = ?', out.id)).toEqual({ status: 'draft', form_id: 'form-contact-us' })
  })
  it('M37.A01 rejects bad slugs, duplicates and unknown forms', async () => {
    expect((await h.fail('M37.A01', { title: 'x', slug: 'Bad Slug' })).issues?.[0]?.path).toBe('slug')
    expect((await h.fail('M37.A01', { title: 'x', slug: 'home' })).reason).toBe('conflict')
    expect((await h.fail('M37.A01', { title: 'x', slug: 'ok', formId: 'nope' })).reason).toBe('not_found')
  })

  it('M37.A02 returns sections, form and the funnel steps that use the page', async () => {
    const out = await h.ok('M37.A02', { pageId: 'lp-spring-promo' })
    expect(out.sections.map((s: { id: string }) => s.id)).toEqual(['sec-spring-1', 'sec-spring-2', 'sec-spring-3'])
    expect(out.form).toEqual({ id: 'form-demo', name: 'Book a demo' })
    expect(out.funnelSteps).toEqual([{ funnelId: 'fn-spring', funnelName: 'Spring promo funnel', stepId: 'step-spring-1', position: 1 }])
    expect(out.sitePages).toEqual([{ websiteId: 'site-micro', pageId: 'sp-micro-landing', path: '/' }])
  })
  it('M37.A02 reports not found', async () => {
    expect((await h.fail('M37.A02', { pageId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M37.A02', {})).issues?.[0]?.path).toBe('pageId')
  })

  it('M37.A03 searches by text and status and can return nothing', async () => {
    expect((await h.ok('M37.A03', { query: 'SPRING' })).pages.map((p: { id: string }) => p.id)).toEqual(['lp-spring-promo'])
    expect((await h.ok('M37.A03', { status: 'draft' })).total).toBe(1)
    expect(await h.ok('M37.A03', { query: 'zzz' })).toEqual({ pages: [], total: 0 })
  })
  it('M37.A03 rejects a bad status', async () => {
    expect((await h.fail('M37.A03', { status: 'live' })).issues?.[0]?.path).toBe('status')
  })

  it('M37.A04 updates content and the hero asset', async () => {
    await h.ok('M37.A04', { pageId: 'lp-webinar', headline: 'New headline', body: 'Body', heroAssetId: 'asset-team-photo' })
    expect(h.row('SELECT headline, body, hero_asset_id FROM landing_pages WHERE id = ?', 'lp-webinar')).toEqual({ headline: 'New headline', body: 'Body', hero_asset_id: 'asset-team-photo' })
  })
  it('M37.A04 needs a field, a real asset and a fresh version', async () => {
    expect((await h.fail('M37.A04', { pageId: 'lp-webinar' })).code).toBe('input_invalid')
    expect((await h.fail('M37.A04', { pageId: 'lp-webinar', heroAssetId: 'nope' })).reason).toBe('not_found')
    await h.ok('M37.A04', { pageId: 'lp-webinar', title: 'A' })
    expect((await h.fail('M37.A04', { pageId: 'lp-webinar', title: 'B', expectedVersion: 1 })).reason).toBe('version_conflict')
  })

  it('M37.A05 adds a section in the middle and shifts the rest', async () => {
    await h.ok('M37.A05', { pageId: 'lp-spring-promo', kind: 'faq', content: 'Questions', position: 2 })
    const rows = h.db.all<{ kind: string; position: number }>('SELECT kind, position FROM landing_page_sections WHERE page_id = ? ORDER BY position', 'lp-spring-promo')
    expect(rows.map((r) => r.kind)).toEqual(['hero', 'faq', 'features', 'cta'])
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4])
  })
  it('M37.A05 rejects bad kinds, positions and unknown pages', async () => {
    expect((await h.fail('M37.A05', { pageId: 'lp-webinar', kind: 'video', content: 'x' })).issues?.[0]?.path).toBe('kind')
    expect((await h.fail('M37.A05', { pageId: 'lp-webinar', kind: 'text', content: 'x', position: 3 })).reason).toBe('invalid_input')
    expect((await h.fail('M37.A05', { pageId: 'nope', kind: 'text', content: 'x' })).reason).toBe('not_found')
  })

  it('M37.A06 reorders sections', async () => {
    await h.ok('M37.A06', { pageId: 'lp-spring-promo', sectionIds: ['sec-spring-3', 'sec-spring-1', 'sec-spring-2'] })
    expect(sectionIds('lp-spring-promo')).toEqual(['sec-spring-3', 'sec-spring-1', 'sec-spring-2'])
  })
  it('M37.A06 rejects partial or foreign section lists', async () => {
    expect((await h.fail('M37.A06', { pageId: 'lp-spring-promo', sectionIds: ['sec-spring-1'] })).reason).toBe('invalid_input')
    expect((await h.fail('M37.A06', { pageId: 'lp-spring-promo', sectionIds: ['sec-spring-1', 'sec-spring-2', 'sec-home-1'] })).reason).toBe('invalid_input')
    expect((await h.fail('M37.A06', { pageId: 'lp-spring-promo', sectionIds: [] })).code).toBe('input_invalid')
  })

  it('M37.A07 attaches a form (joined) and detaches it', async () => {
    const out = await h.ok('M37.A07', { pageId: 'lp-webinar', formId: 'form-newsletter' })
    expect(out.form).toEqual({ id: 'form-newsletter', name: 'Newsletter signup' })
    expect(h.row('SELECT form_id FROM landing_pages WHERE id = ?', 'lp-webinar')?.form_id).toBe('form-newsletter')
    await h.ok('M37.A07', { pageId: 'lp-webinar', formId: null })
    expect(h.row('SELECT form_id FROM landing_pages WHERE id = ?', 'lp-webinar')?.form_id).toBeNull()
  })
  it('M37.A07 rejects unknown forms and pages', async () => {
    expect((await h.fail('M37.A07', { pageId: 'lp-webinar', formId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M37.A07', { pageId: 'nope', formId: 'form-contact-us' })).reason).toBe('not_found')
    expect((await h.fail('M37.A07', { pageId: 'lp-webinar' })).issues?.[0]?.path).toBe('formId')
  })

  it('M37.A08 sets SEO metadata', async () => {
    await h.ok('M37.A08', { pageId: 'lp-webinar', seoTitle: 'Webinar', seoDescription: 'Join us' })
    expect(h.row('SELECT seo_title, seo_description FROM landing_pages WHERE id = ?', 'lp-webinar')).toEqual({ seo_title: 'Webinar', seo_description: 'Join us' })
  })
  it('M37.A08 needs a field and limits length', async () => {
    expect((await h.fail('M37.A08', { pageId: 'lp-webinar' })).code).toBe('input_invalid')
    expect((await h.fail('M37.A08', { pageId: 'lp-webinar', seoTitle: 'x'.repeat(71) })).issues?.[0]?.path).toBe('seoTitle')
  })

  it('M37.A09 publishes a ready page (simulated)', async () => {
    await h.ok('M37.A05', { pageId: 'lp-webinar', kind: 'hero', content: 'Join' })
    const out = await h.ok('M37.A09', { pageId: 'lp-webinar' })
    expect(out).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.row('SELECT status FROM landing_pages WHERE id = ?', 'lp-webinar')?.status).toBe('published')
  })
  it('M37.A09 lists what is missing and rejects published pages', async () => {
    const e = await h.fail('M37.A09', { pageId: 'lp-webinar' })
    expect(e.reason).toBe('not_publishable')
    expect(e.message).toContain('sections')
    expect((await h.fail('M37.A09', { pageId: 'lp-home' })).reason).toBe('already_published')
    expect((await h.fail('M37.A09', { pageId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M37.A09', {})).issues?.[0]?.path).toBe('pageId')
  })

  it('M37.A10 unpublishes and reports affected published funnels', async () => {
    const out = await h.ok('M37.A10', { pageId: 'lp-spring-promo' })
    expect(out.status).toBe('unpublished')
    expect(out.affectedFunnels).toEqual([{ funnelId: 'fn-spring', name: 'Spring promo funnel' }])
    expect(h.row('SELECT status FROM landing_pages WHERE id = ?', 'lp-spring-promo')?.status).toBe('unpublished')
  })
  it('M37.A10 rejects pages that are not published', async () => {
    expect((await h.fail('M37.A10', { pageId: 'lp-webinar' })).reason).toBe('not_published')
    expect((await h.fail('M37.A10', { pageId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M37.A10', { pageId: '' })).issues?.[0]?.path).toBe('pageId')
  })
  guardInvalidCoverage('M37')
})

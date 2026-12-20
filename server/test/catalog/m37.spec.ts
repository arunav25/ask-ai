import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M37 landing pages', () => {
  it('M37.A01 smoke creates a draft page with a derived slug', async () => {
    const p = await h.ok('M37.A01', { name: 'Black Friday Deal', formId: 'form-contact-us' })
    expect(p).toMatchObject({ slug: 'black-friday-deal', status: 'draft', formId: 'form-contact-us', title: 'Black Friday Deal' })
    expect(h.repos().landingPages.get(p.id)?.slug).toBe('black-friday-deal')
  })
  it('M37.A01 invalid input, duplicate slug, unknown form', async () => {
    await h.invalid('M37.A01', { name: '' }, 'name')
    await h.invalid('M37.A01', { name: 'x', slug: 'Not A Slug' }, 'slug')
    await h.reason('M37.A01', { name: 'Other', slug: 'home' }, 'invalid_state')
    await h.reason('M37.A01', { name: 'x', formId: 'nope' }, 'not_found')
    await h.reason('M37.A01', { name: '!!!' }, 'invalid_state')
  })

  it('M37.A02 smoke returns sections, form and SEO', async () => {
    const p = await h.ok('M37.A02', { pageId: 'lp-home' })
    expect(p.sections.map((s: { id: string }) => s.id)).toEqual(['sec-home-1', 'sec-home-2', 'sec-home-3'])
    expect(p.form).toEqual({ id: 'form-contact-us', name: 'Contact us', status: 'published' })
    expect(p.seo.title).toBe('Ask AI')
    expect((await h.ok('M37.A02', { pageId: 'lp-thanks' })).form).toBeNull()
  })
  it('M37.A02 invalid input and unknown id', async () => {
    await h.invalid('M37.A02', {}, 'pageId')
    await h.reason('M37.A02', { pageId: 'nope' }, 'not_found')
  })

  it('M37.A03 smoke searches by status, text and form; empty is not an error', async () => {
    expect((await h.ok('M37.A03', { status: 'published' })).items.map((i: { id: string }) => i.id)).toEqual(['lp-home', 'lp-webinar'])
    expect((await h.ok('M37.A03', { query: 'spring' })).items).toMatchObject([{ id: 'lp-promo', sectionCount: 0 }])
    expect((await h.ok('M37.A03', { formId: 'form-contact-us' })).total).toBe(2)
    expect(await h.ok('M37.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
  })
  it('M37.A03 invalid paging and status', async () => {
    await h.invalid('M37.A03', { limit: 0 }, 'limit')
    await h.invalid('M37.A03', { status: 'live' }, 'status')
  })

  it('M37.A04 smoke updates name, title and slug', async () => {
    const p = await h.ok('M37.A04', { pageId: 'lp-thanks', title: 'Thank you!', slug: 'thank-you', expectedVersion: 1 })
    expect(p).toMatchObject({ title: 'Thank you!', slug: 'thank-you', version: 2 })
    expect(h.repos().landingPages.get('lp-thanks')?.slug).toBe('thank-you')
  })
  it('M37.A04 invalid: empty update, taken slug, stale version, unknown id', async () => {
    await h.invalid('M37.A04', { pageId: 'lp-thanks' }, 'name')
    await h.reason('M37.A04', { pageId: 'lp-thanks', slug: 'home' }, 'invalid_state')
    await h.reason('M37.A04', { pageId: 'lp-thanks', name: 'x', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M37.A04', { pageId: 'nope', name: 'x' }, 'not_found')
  })

  it('M37.A05 smoke appends a section with a media asset', async () => {
    const out = await h.ok('M37.A05', { pageId: 'lp-thanks', kind: 'image', heading: 'Look', mediaAssetId: 'asset-hero' })
    expect(out.section).toMatchObject({ kind: 'image', position: 1, mediaAssetId: 'asset-hero' })
    expect(h.repos().pageSections.get(out.section.id)?.landingPageId).toBe('lp-thanks')
    expect((await h.ok('M39.A08', { assetId: 'asset-hero' })).total).toBe(2)
  })
  it('M37.A05 invalid: bad kind, missing media, form section without a form, unknown asset', async () => {
    await h.invalid('M37.A05', { pageId: 'lp-thanks', kind: 'banner' }, 'kind')
    await h.reason('M37.A05', { pageId: 'lp-thanks', kind: 'image' }, 'invalid_state')
    await h.reason('M37.A05', { pageId: 'lp-thanks', kind: 'form' }, 'invalid_state')
    await h.reason('M37.A05', { pageId: 'lp-thanks', kind: 'hero', mediaAssetId: 'nope' }, 'not_found')
    await h.reason('M37.A05', { pageId: 'lp-thanks', kind: 'text', expectedVersion: 2 }, 'version_conflict')
  })

  it('M37.A06 smoke reorders sections', async () => {
    const out = await h.ok('M37.A06', { pageId: 'lp-home', sectionIds: ['sec-home-3', 'sec-home-1', 'sec-home-2'] })
    expect(out.sections.map((s: { id: string }) => s.id)).toEqual(['sec-home-3', 'sec-home-1', 'sec-home-2'])
    expect(h.repos().pageSections.get('sec-home-3')?.position).toBe(1)
  })
  it('M37.A06 invalid lists', async () => {
    await h.invalid('M37.A06', { pageId: 'lp-home', sectionIds: [] }, 'sectionIds')
    await h.reason('M37.A06', { pageId: 'lp-home', sectionIds: ['sec-home-1'] }, 'invalid_state')
    await h.reason('M37.A06', { pageId: 'lp-home', sectionIds: ['sec-home-1', 'sec-home-2', 'sec-web-1'] }, 'invalid_state')
  })

  it('M37.A07 smoke attaches a published form, joined from the forms module', async () => {
    const out = await h.ok('M37.A07', { pageId: 'lp-thanks', formId: 'form-contact-us' })
    expect(out.form).toMatchObject({ id: 'form-contact-us', status: 'published' })
    expect(h.repos().landingPages.get('lp-thanks')?.formId).toBe('form-contact-us')
  })
  it('M37.A07 invalid: draft form, unknown form, unknown page', async () => {
    await h.reason('M37.A07', { pageId: 'lp-thanks', formId: 'form-draft-feedback' }, 'invalid_state')
    await h.reason('M37.A07', { pageId: 'lp-thanks', formId: 'nope' }, 'not_found')
    await h.reason('M37.A07', { pageId: 'nope', formId: 'form-contact-us' }, 'not_found')
    await h.invalid('M37.A07', { pageId: 'lp-thanks' }, 'formId')
  })

  it('M37.A08 smoke merges SEO metadata', async () => {
    const out = await h.ok('M37.A08', { pageId: 'lp-home', description: 'Updated', noIndex: false })
    expect(out.seo).toEqual({ title: 'Ask AI', description: 'Updated', noIndex: false })
    expect(JSON.parse(h.repos().landingPages.get('lp-home')!.seoJson).description).toBe('Updated')
  })
  it('M37.A08 invalid: empty update, long description, stale version', async () => {
    await h.invalid('M37.A08', { pageId: 'lp-home' }, 'title')
    await h.invalid('M37.A08', { pageId: 'lp-home', description: 'x'.repeat(161) }, 'description')
    await h.reason('M37.A08', { pageId: 'lp-home', title: 'x', expectedVersion: 8 }, 'version_conflict')
  })

  it('M37.A09 smoke publishes a draft page with a section', async () => {
    await h.ok('M37.A05', { pageId: 'lp-thanks', kind: 'text', body: 'Thanks' })
    const out = await h.ok('M37.A09', { pageId: 'lp-thanks' })
    expect(out).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().landingPages.get('lp-thanks')?.status).toBe('published')
  })
  it('M37.A09 invalid state: no sections, unpublished form, stale version', async () => {
    await h.reason('M37.A09', { pageId: 'lp-thanks' }, 'invalid_state')
    await h.ok('M37.A05', { pageId: 'lp-promo', kind: 'text', body: 'Promo' })
    await h.reason('M37.A09', { pageId: 'lp-promo' }, 'invalid_state')
    await h.reason('M37.A09', { pageId: 'lp-home', expectedVersion: 5 }, 'version_conflict')
    await h.reason('M37.A09', { pageId: 'nope' }, 'not_found')
  })

  it('M37.A10 smoke unpublishes an unused page', async () => {
    const p = await h.ok('M37.A01', { name: 'Fresh page' })
    await h.ok('M37.A05', { pageId: p.id, kind: 'text', body: 'Hi' })
    await h.ok('M37.A09', { pageId: p.id })
    const out = await h.ok('M37.A10', { pageId: p.id })
    expect(out.status).toBe('unpublished')
    expect(h.repos().landingPages.get(p.id)?.status).toBe('unpublished')
  })
  it('M37.A10 invalid: not published, used by a published funnel, unknown id', async () => {
    await h.reason('M37.A10', { pageId: 'lp-thanks' }, 'invalid_state')
    await h.reason('M37.A10', { pageId: 'lp-webinar' }, 'invalid_state')
    expect(h.repos().landingPages.get('lp-webinar')?.status).toBe('published')
    await h.invalid('M37.A10', { pageId: '' }, 'pageId')
    await h.reason('M37.A10', { pageId: 'nope' }, 'not_found')
  })
})

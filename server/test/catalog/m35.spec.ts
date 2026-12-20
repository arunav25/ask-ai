import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

const newSite = async (name = 'Test site') => (await h.ok('M35.A01', { name })).id as string

describe('M35 websites', () => {
  it('M35.A01 smoke creates a draft site that an independent read finds', async () => {
    const w = await h.ok('M35.A01', { name: 'Docs', domain: 'Docs.Example.com' })
    expect(w).toMatchObject({ status: 'draft', version: 1, domain: 'docs.example.com', homePageId: null })
    expect(h.repos().websites.get(w.id)?.name).toBe('Docs')
  })
  it('M35.A01 invalid input and duplicate names', async () => {
    await h.invalid('M35.A01', { name: '' }, 'name')
    await h.invalid('M35.A01', { name: 'x', domain: 'not a host' }, 'domain')
    expect((await h.fail('M35.A01', { name: 'Help Center' })).code).toBe('handler_error')
  })

  it('M35.A02 smoke returns pages, navigation and SEO', async () => {
    const w = await h.ok('M35.A02', { websiteId: 'site-main' })
    expect(w.pages.map((p: { slug: string }) => p.slug)).toEqual(['home', 'webinar', 'about'])
    expect(w.navigation).toHaveLength(3)
    expect(w.seo).toEqual({ title: 'Ask AI', description: 'Conversational CRM' })
    expect(w.homePageId).toBe('wp-main-home')
  })
  it('M35.A02 invalid input, unknown and foreign-workspace ids', async () => {
    await h.invalid('M35.A02', {}, 'websiteId')
    await h.reason('M35.A02', { websiteId: 'nope' }, 'not_found')
    expect(await h.fail('M35.A02', { websiteId: 'site-main' }, 'other')).toMatchObject({ code: 'handler_error', reason: 'not_found' })
  })

  it('M35.A03 smoke lists with page counts; empty is not an error', async () => {
    const all = await h.ok('M35.A03', {})
    expect(all.items.map((i: { id: string; pageCount: number }) => [i.id, i.pageCount])).toEqual([['site-main', 3], ['site-help', 1]])
    expect((await h.ok('M35.A03', { status: 'draft' })).items.map((i: { id: string }) => i.id)).toEqual(['site-help'])
    expect(await h.ok('M35.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
  })
  it('M35.A03 invalid paging and status', async () => {
    await h.invalid('M35.A03', { limit: 0 }, 'limit')
    await h.invalid('M35.A03', { status: 'live' }, 'status')
  })

  it('M35.A04 smoke renames and bumps the version', async () => {
    const out = await h.ok('M35.A04', { websiteId: 'site-help', name: 'Support Hub', expectedVersion: 1 })
    expect(out).toMatchObject({ name: 'Support Hub', version: 2 })
    expect(h.repos().websites.get('site-help')?.name).toBe('Support Hub')
  })
  it('M35.A04 invalid input, stale version, unknown id, duplicate name', async () => {
    await h.invalid('M35.A04', { websiteId: 'site-help', name: ' ' }, 'name')
    await h.reason('M35.A04', { websiteId: 'site-help', name: 'X', expectedVersion: 9 }, 'version_conflict')
    await h.reason('M35.A04', { websiteId: 'nope', name: 'X' }, 'not_found')
    expect((await h.fail('M35.A04', { websiteId: 'site-help', name: 'Ask AI Marketing' })).code).toBe('handler_error')
  })

  it('M35.A05 smoke appends a page linked to a landing page', async () => {
    const out = await h.ok('M35.A05', { websiteId: 'site-help', title: 'Contact Us', landingPageId: 'lp-thanks', expectedVersion: 1 })
    expect(out.page).toMatchObject({ slug: 'contact-us', position: 2, landingPageId: 'lp-thanks' })
    expect(out.websiteVersion).toBe(2)
    expect(h.repos().websitePages.get(out.page.id)?.websiteId).toBe('site-help')
  })
  it('M35.A05 invalid input, duplicate slug, unknown landing page, stale version', async () => {
    await h.invalid('M35.A05', { websiteId: 'site-help', title: '' }, 'title')
    await h.invalid('M35.A05', { websiteId: 'site-help', title: 'x', slug: 'Bad Slug' }, 'slug')
    await h.reason('M35.A05', { websiteId: 'site-help', title: 'Again', slug: 'getting-started' }, 'invalid_state')
    await h.reason('M35.A05', { websiteId: 'site-help', title: 'Again', landingPageId: 'nope' }, 'not_found')
    await h.reason('M35.A05', { websiteId: 'site-help', title: 'Again', expectedVersion: 5 }, 'version_conflict')
  })

  it('M35.A06 smoke sets the home page', async () => {
    const out = await h.ok('M35.A06', { websiteId: 'site-main', pageId: 'wp-main-about' })
    expect(out.homePageId).toBe('wp-main-about')
    expect(h.repos().websites.get('site-main')?.homePageId).toBe('wp-main-about')
  })
  it('M35.A06 invalid input, page of another site, unknown page', async () => {
    await h.invalid('M35.A06', { websiteId: 'site-main' }, 'pageId')
    await h.reason('M35.A06', { websiteId: 'site-main', pageId: 'wp-help-start' }, 'invalid_state')
    await h.reason('M35.A06', { websiteId: 'site-main', pageId: 'nope' }, 'not_found')
  })

  it('M35.A07 smoke replaces the navigation', async () => {
    const out = await h.ok('M35.A07', { websiteId: 'site-main', items: [{ label: 'About', pageId: 'wp-main-about' }, { label: 'Blog', url: 'https://blog.example.test' }] })
    expect(out.items).toHaveLength(2)
    expect(JSON.parse(h.repos().websites.get('site-main')!.navigationJson)).toEqual(out.items)
    expect((await h.ok('M35.A02', { websiteId: 'site-main' })).navigation).toEqual(out.items)
  })
  it('M35.A07 invalid items: both or neither target, foreign page', async () => {
    await h.invalid('M35.A07', { websiteId: 'site-main', items: [{ label: 'x' }] }, 'items.0.pageId')
    await h.invalid('M35.A07', { websiteId: 'site-main', items: [{ label: 'x', pageId: 'a', url: 'https://a.example.test' }] }, 'items.0.pageId')
    await h.reason('M35.A07', { websiteId: 'site-main', items: [{ label: 'x', pageId: 'wp-help-start' }] }, 'invalid_state')
  })

  it('M35.A08 smoke merges SEO defaults', async () => {
    const out = await h.ok('M35.A08', { websiteId: 'site-main', noIndex: true, description: 'New text' })
    expect(out.seo).toEqual({ title: 'Ask AI', description: 'New text', noIndex: true })
    expect(JSON.parse(h.repos().websites.get('site-main')!.seoJson).noIndex).toBe(true)
  })
  it('M35.A08 invalid input: empty update, long title, bad URL', async () => {
    await h.invalid('M35.A08', { websiteId: 'site-main' }, 'title')
    await h.invalid('M35.A08', { websiteId: 'site-main', title: 'x'.repeat(71) }, 'title')
    await h.invalid('M35.A08', { websiteId: 'site-main', canonicalUrl: 'nope' }, 'canonicalUrl')
  })

  it('M35.A09 smoke publishes a site after its landing pages are live', async () => {
    const id = await newSite('Launch site')
    const page = await h.ok('M35.A05', { websiteId: id, title: 'Start', landingPageId: 'lp-home' })
    await h.ok('M35.A06', { websiteId: id, pageId: page.page.id })
    const out = await h.ok('M35.A09', { websiteId: id })
    expect(out).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().websites.get(id)?.status).toBe('published')
  })
  it('M35.A09 invalid state: no home page, unpublished landing page, stale version', async () => {
    await h.reason('M35.A09', { websiteId: 'site-help' }, 'invalid_state')
    const id = await newSite()
    const page = await h.ok('M35.A05', { websiteId: id, title: 'Start', landingPageId: 'lp-thanks' })
    await h.ok('M35.A06', { websiteId: id, pageId: page.page.id })
    const f = await h.fail('M35.A09', { websiteId: id })
    expect(f.reason).toBe('invalid_state')
    await h.reason('M35.A09', { websiteId: 'site-main', expectedVersion: 1 }, 'version_conflict')
    await h.reason('M35.A09', { websiteId: 'nope' }, 'not_found')
  })

  it('M35.A10 smoke unpublishes a published site', async () => {
    const out = await h.ok('M35.A10', { websiteId: 'site-main' })
    expect(out.status).toBe('unpublished')
    expect(h.repos().websites.get('site-main')?.status).toBe('unpublished')
    expect((await h.ok('M35.A02', { websiteId: 'site-main' })).pages).toHaveLength(3)
  })
  it('M35.A10 invalid state and input', async () => {
    await h.reason('M35.A10', { websiteId: 'site-help' }, 'invalid_state')
    await h.invalid('M35.A10', { websiteId: '' }, 'websiteId')
    await h.reason('M35.A10', { websiteId: 'nope' }, 'not_found')
  })

  it('joins: a site page reads its landing page, and a landing page unpublish is blocked while a published site uses it', async () => {
    expect((await h.ok('M35.A02', { websiteId: 'site-main' })).pages[0].landingPageId).toBe('lp-home')
    const f = await h.fail('M37.A10', { pageId: 'lp-home' })
    expect(f.reason).toBe('invalid_state')
  })
})

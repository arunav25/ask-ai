import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

const FUTURE = '2026-02-01T10:00:00.000Z'

describe('M38 blogs', () => {
  it('M38.A01 smoke creates a draft post with sorted unique categories', async () => {
    const p = await h.ok('M38.A01', { title: 'Hello World', authorUserId: 'u-mgr-fay', categories: ['News', 'guides', 'news'], body: 'Text' })
    expect(p).toMatchObject({ slug: 'hello-world', status: 'draft', categories: ['guides', 'news'], authorUserId: 'u-mgr-fay' })
    expect(h.repos().blogPosts.get(p.id)?.body).toBe('Text')
  })
  it('M38.A01 invalid input, inactive or unknown author, duplicate slug', async () => {
    await h.invalid('M38.A01', { title: '', authorUserId: 'u-mgr-fay' }, 'title')
    await h.invalid('M38.A01', { title: 'x', authorUserId: 'u-mgr-fay', categories: ['Bad Cat'] }, 'categories.0')
    await h.reason('M38.A01', { title: 'x', authorUserId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M38.A01', { title: 'x', authorUserId: 'nope' }, 'not_found')
    await h.reason('M38.A01', { title: 'We launched', authorUserId: 'u-mgr-fay' }, 'invalid_state')
  })

  it('M38.A02 smoke joins the author and the cover asset', async () => {
    const p = await h.ok('M38.A02', { postId: 'post-launch' })
    expect(p.author).toEqual({ id: 'u-mgr-fay', name: 'Fay Morgan', active: true })
    expect(p.coverAsset).toMatchObject({ id: 'asset-cover', fileName: 'cover-launch.jpg' })
    expect(p.categories).toEqual(['news', 'product'])
    expect((await h.ok('M38.A02', { postId: 'post-tips' })).coverAsset).toBeNull()
  })
  it('M38.A02 invalid input and unknown id', async () => {
    await h.invalid('M38.A02', {}, 'postId')
    await h.reason('M38.A02', { postId: 'nope' }, 'not_found')
  })

  it('M38.A03 smoke filters by status, author and category', async () => {
    expect((await h.ok('M38.A03', { status: 'draft' })).items).toMatchObject([{ id: 'post-tips', authorName: 'Ana Reyes' }])
    expect((await h.ok('M38.A03', { authorUserId: 'u-mgr-fay' })).total).toBe(2)
    expect((await h.ok('M38.A03', { category: 'guides' })).items.map((i: { id: string }) => i.id)).toEqual(['post-tips'])
    expect((await h.ok('M38.A03', { query: 'crm' })).total).toBe(1)
    expect(await h.ok('M38.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
  })
  it('M38.A03 invalid paging, status and category', async () => {
    await h.invalid('M38.A03', { limit: 0 }, 'limit')
    await h.invalid('M38.A03', { status: 'live' }, 'status')
    await h.invalid('M38.A03', { category: 'Bad Cat' }, 'category')
  })

  it('M38.A04 smoke updates fields and clears the cover', async () => {
    const p = await h.ok('M38.A04', { postId: 'post-launch', title: 'We launched!', coverAssetId: null, expectedVersion: 1 })
    expect(p).toMatchObject({ title: 'We launched!', version: 2 })
    expect(h.repos().blogPosts.get('post-launch')?.coverAssetId).toBeNull()
  })
  it('M38.A04 invalid: empty update, taken slug, unknown cover, stale version', async () => {
    await h.invalid('M38.A04', { postId: 'post-tips' }, 'title')
    await h.reason('M38.A04', { postId: 'post-tips', slug: 'we-launched' }, 'invalid_state')
    await h.reason('M38.A04', { postId: 'post-tips', coverAssetId: 'nope' }, 'not_found')
    await h.reason('M38.A04', { postId: 'post-tips', title: 'x', expectedVersion: 4 }, 'version_conflict')
  })

  it('M38.A05 smoke assigns a new author', async () => {
    const out = await h.ok('M38.A05', { postId: 'post-tips', authorUserId: 'u-rep-ben' })
    expect(out).toMatchObject({ authorUserId: 'u-rep-ben', authorName: 'Ben Fischer' })
    expect(h.repos().blogPosts.get('post-tips')?.authorUserId).toBe('u-rep-ben')
  })
  it('M38.A05 invalid: inactive and unknown users, stale version', async () => {
    await h.invalid('M38.A05', { postId: 'post-tips' }, 'authorUserId')
    await h.reason('M38.A05', { postId: 'post-tips', authorUserId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M38.A05', { postId: 'post-tips', authorUserId: 'nope' }, 'not_found')
    await h.reason('M38.A05', { postId: 'post-tips', authorUserId: 'u-rep-ben', expectedVersion: 3 }, 'version_conflict')
  })

  it('M38.A06 smoke replaces categories and an empty list clears them', async () => {
    expect((await h.ok('M38.A06', { postId: 'post-tips', categories: ['zeta', 'alpha', 'zeta'] })).categories).toEqual(['alpha', 'zeta'])
    expect(JSON.parse(h.repos().blogPosts.get('post-tips')!.categoriesJson)).toEqual(['alpha', 'zeta'])
    expect((await h.ok('M38.A06', { postId: 'post-tips', categories: [] })).categories).toEqual([])
  })
  it('M38.A06 invalid categories', async () => {
    await h.invalid('M38.A06', { postId: 'post-tips', categories: ['A B'] }, 'categories.0')
    await h.invalid('M38.A06', { postId: 'post-tips', categories: Array.from({ length: 11 }, (_, i) => `c${i}`) }, 'categories')
    await h.reason('M38.A06', { postId: 'nope', categories: [] }, 'not_found')
  })

  it('M38.A07 smoke sets SEO metadata', async () => {
    const out = await h.ok('M38.A07', { postId: 'post-tips', title: 'Tips', canonicalUrl: 'https://blog.example.test/tips' })
    expect(out.seo).toEqual({ title: 'Tips', canonicalUrl: 'https://blog.example.test/tips' })
    expect(JSON.parse(h.repos().blogPosts.get('post-tips')!.seoJson).title).toBe('Tips')
  })
  it('M38.A07 invalid: empty update, bad URL, stale version', async () => {
    await h.invalid('M38.A07', { postId: 'post-tips' }, 'title')
    await h.invalid('M38.A07', { postId: 'post-tips', canonicalUrl: 'x' }, 'canonicalUrl')
    await h.reason('M38.A07', { postId: 'post-tips', title: 'x', expectedVersion: 6 }, 'version_conflict')
  })

  it('M38.A08 smoke schedules a draft and stores no publish time', async () => {
    const out = await h.ok('M38.A08', { postId: 'post-tips', scheduledFor: FUTURE })
    expect(out).toMatchObject({ status: 'scheduled', scheduledFor: FUTURE, publishedAt: null })
    expect(h.repos().blogPosts.get('post-tips')?.status).toBe('scheduled')
  })
  it('M38.A08 invalid: past time, bad date, published post, empty body', async () => {
    await h.reason('M38.A08', { postId: 'post-tips', scheduledFor: '2026-01-01T00:00:00.000Z' }, 'invalid_state')
    await h.invalid('M38.A08', { postId: 'post-tips', scheduledFor: 'tomorrow' }, 'scheduledFor')
    await h.reason('M38.A08', { postId: 'post-launch', scheduledFor: FUTURE }, 'invalid_state')
    const e = await h.ok('M38.A01', { title: 'Empty', authorUserId: 'u-mgr-fay' })
    await h.reason('M38.A08', { postId: e.id, scheduledFor: FUTURE }, 'invalid_state')
  })

  it('M38.A09 smoke publishes a scheduled post and clears the schedule', async () => {
    const out = await h.ok('M38.A09', { postId: 'post-future' })
    expect(out).toMatchObject({ status: 'published', scheduledFor: null, publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().blogPosts.get('post-future')?.status).toBe('published')
  })
  it('M38.A09 invalid state: empty body, inactive author, stale version', async () => {
    const e = await h.ok('M38.A01', { title: 'Empty', authorUserId: 'u-mgr-fay' })
    await h.reason('M38.A09', { postId: e.id }, 'invalid_state')
    h.db.run("UPDATE users SET active = 0 WHERE id = 'u-rep-ana'")
    await h.reason('M38.A09', { postId: 'post-tips' }, 'invalid_state')
    await h.reason('M38.A09', { postId: 'post-tips', expectedVersion: 5 }, 'version_conflict')
    await h.reason('M38.A09', { postId: 'nope' }, 'not_found')
  })

  it('M38.A10 smoke unpublishes a post and cancels a schedule', async () => {
    expect((await h.ok('M38.A10', { postId: 'post-launch' })).status).toBe('unpublished')
    expect(h.repos().blogPosts.get('post-launch')?.status).toBe('unpublished')
    expect(await h.ok('M38.A10', { postId: 'post-future' })).toMatchObject({ status: 'draft', scheduledFor: null })
  })
  it('M38.A10 invalid: draft post, bad input, unknown id', async () => {
    await h.reason('M38.A10', { postId: 'post-tips' }, 'invalid_state')
    await h.invalid('M38.A10', { postId: '' }, 'postId')
    await h.reason('M38.A10', { postId: 'nope' }, 'not_found')
  })
})

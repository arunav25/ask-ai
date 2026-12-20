import { beforeEach, describe, expect, it } from 'vitest'
import { guardInvalidCoverage, plainHarness, type PlainHarness } from './harness.js'

let h: PlainHarness
beforeEach(() => {
  h = plainHarness()
})

describe('M38 blogs', () => {
  it('M38.A01 creates a draft post with a generated slug', async () => {
    const out = await h.ok('M38.A01', { title: 'Hello World!', body: 'Text', authorId: 'u-rep-ana', categories: ['News', 'news', 'tips'] })
    expect(out).toMatchObject({ slug: 'hello-world', status: 'draft', categories: ['news', 'tips'] })
    expect(h.row('SELECT author_id, status FROM blog_posts WHERE id = ?', out.id)).toEqual({ author_id: 'u-rep-ana', status: 'draft' })
  })
  it('M38.A01 rejects empty bodies, duplicate slugs, unknown and inactive authors', async () => {
    expect((await h.fail('M38.A01', { title: 'x', body: '' })).issues?.[0]?.path).toBe('body')
    expect((await h.fail('M38.A01', { title: 'x', slug: 'welcome', body: 'b' })).reason).toBe('conflict')
    expect((await h.fail('M38.A01', { title: 'x', body: 'b', authorId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M38.A01', { title: 'x', body: 'b', authorId: 'u-rep-dev' })).reason).toBe('invalid_input')
    expect((await h.fail('M38.A01', { title: '!!!', body: 'b' })).reason).toBe('invalid_input')
  })

  it('M38.A02 returns the post with its author and cover asset joined', async () => {
    const out = await h.ok('M38.A02', { postId: 'post-welcome' })
    expect(out.author).toMatchObject({ id: 'u-rep-ana', name: 'Ana Reyes' })
    expect(out.coverAsset).toEqual({ id: 'asset-hero-spring', name: 'spring-hero.jpg', altText: 'Spring sale banner' })
    expect((await h.ok('M38.A02', { postId: 'post-orphan' })).author).toBeNull()
  })
  it('M38.A02 reports not found', async () => {
    expect((await h.fail('M38.A02', { postId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M38.A02', {})).issues?.[0]?.path).toBe('postId')
  })

  it('M38.A03 searches by text, status, author and category', async () => {
    expect((await h.ok('M38.A03', { query: 'tips' })).posts.map((p: { id: string }) => p.id)).toEqual(['post-tips'])
    expect((await h.ok('M38.A03', { authorId: 'u-rep-ana' })).total).toBe(2)
    expect((await h.ok('M38.A03', { category: 'news' })).total).toBe(3)
    expect((await h.ok('M38.A03', { status: 'scheduled' })).posts[0].id).toBe('post-launch')
    expect(await h.ok('M38.A03', { query: 'zzz' })).toEqual({ posts: [], total: 0 })
  })
  it('M38.A03 rejects a bad status', async () => {
    expect((await h.fail('M38.A03', { status: 'live' })).issues?.[0]?.path).toBe('status')
  })

  it('M38.A04 updates a post and sets a cover asset', async () => {
    await h.ok('M38.A04', { postId: 'post-tips', title: 'Six sales tips', coverAssetId: 'asset-team-photo' })
    expect(h.row('SELECT title, cover_asset_id FROM blog_posts WHERE id = ?', 'post-tips')).toEqual({ title: 'Six sales tips', cover_asset_id: 'asset-team-photo' })
  })
  it('M38.A04 needs a field, a real asset and a fresh version', async () => {
    expect((await h.fail('M38.A04', { postId: 'post-tips' })).code).toBe('input_invalid')
    expect((await h.fail('M38.A04', { postId: 'post-tips', coverAssetId: 'nope' })).reason).toBe('not_found')
    await h.ok('M38.A04', { postId: 'post-tips', title: 'A' })
    expect((await h.fail('M38.A04', { postId: 'post-tips', title: 'B', expectedVersion: 1 })).reason).toBe('version_conflict')
  })

  it('M38.A05 assigns an author', async () => {
    const out = await h.ok('M38.A05', { postId: 'post-orphan', authorId: 'u-rep-cleo' })
    expect(out.authorName).toBe('Cleo Adams')
    expect(h.row('SELECT author_id FROM blog_posts WHERE id = ?', 'post-orphan')?.author_id).toBe('u-rep-cleo')
  })
  it('M38.A05 rejects unknown, inactive authors and unknown posts', async () => {
    expect((await h.fail('M38.A05', { postId: 'post-orphan', authorId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M38.A05', { postId: 'post-orphan', authorId: 'u-rep-dev' })).reason).toBe('invalid_input')
    expect((await h.fail('M38.A05', { postId: 'nope', authorId: 'u-rep-ana' })).reason).toBe('not_found')
    expect((await h.fail('M38.A05', { postId: 'post-orphan' })).issues?.[0]?.path).toBe('authorId')
  })

  it('M38.A06 replaces and de-duplicates categories', async () => {
    await h.ok('M38.A06', { postId: 'post-tips', categories: ['Growth', 'growth', 'sales'] })
    expect(JSON.parse(h.row('SELECT categories FROM blog_posts WHERE id = ?', 'post-tips')?.categories)).toEqual(['growth', 'sales'])
    await h.ok('M38.A06', { postId: 'post-tips', categories: [] })
    expect(h.row('SELECT categories FROM blog_posts WHERE id = ?', 'post-tips')?.categories).toBe('[]')
  })
  it('M38.A06 and M38.A01 reject unknown categories with not_found', async () => {
    const a = await h.fail('M38.A06', { postId: 'post-tips', categories: ['sales', 'typo'] })
    expect(a.reason).toBe('not_found')
    expect(a.message).toContain('typo')
    expect(h.row('SELECT categories FROM blog_posts WHERE id = ?', 'post-tips')?.categories).toBe('["sales","tips"]')
    expect((await h.fail('M38.A01', { title: 'T', body: 'B', categories: ['nope'] })).reason).toBe('not_found')
  })
  it('M38.A06 rejects too many categories and unknown posts', async () => {
    expect((await h.fail('M38.A06', { postId: 'post-tips', categories: Array.from({ length: 11 }, (_, i) => `c${i}`) })).issues?.[0]?.path).toBe('categories')
    expect((await h.fail('M38.A06', { postId: 'nope', categories: [] })).reason).toBe('not_found')
  })

  it('M38.A07 sets SEO metadata', async () => {
    await h.ok('M38.A07', { postId: 'post-tips', seoTitle: 'Tips', seoDescription: 'Sales tips' })
    expect(h.row('SELECT seo_title, seo_description FROM blog_posts WHERE id = ?', 'post-tips')).toEqual({ seo_title: 'Tips', seo_description: 'Sales tips' })
  })
  it('M38.A07 needs a field and limits length', async () => {
    expect((await h.fail('M38.A07', { postId: 'post-tips' })).code).toBe('input_invalid')
    expect((await h.fail('M38.A07', { postId: 'post-tips', seoDescription: 'x'.repeat(161) })).issues?.[0]?.path).toBe('seoDescription')
  })

  it('M38.A08 schedules a post for a future time (simulated)', async () => {
    const out = await h.ok('M38.A08', { postId: 'post-tips', scheduledAt: '2026-03-01T10:00:00Z' })
    expect(out).toMatchObject({ status: 'scheduled', scheduledAt: '2026-03-01T10:00:00.000Z' })
    expect(h.row('SELECT status, scheduled_at FROM blog_posts WHERE id = ?', 'post-tips')).toEqual({ status: 'scheduled', scheduled_at: '2026-03-01T10:00:00.000Z' })
  })
  it('M38.A08 rejects past times, missing authors, published posts and bad dates', async () => {
    expect((await h.fail('M38.A08', { postId: 'post-tips', scheduledAt: '2026-01-05T08:00:00Z' })).reason).toBe('invalid_input')
    expect((await h.fail('M38.A08', { postId: 'post-orphan', scheduledAt: '2026-03-01T10:00:00Z' })).reason).toBe('not_publishable')
    expect((await h.fail('M38.A08', { postId: 'post-welcome', scheduledAt: '2026-03-01T10:00:00Z' })).reason).toBe('already_published')
    expect((await h.fail('M38.A08', { postId: 'post-tips', scheduledAt: 'tomorrow' })).issues?.[0]?.path).toBe('scheduledAt')
  })

  it('M38.A09 publishes a post and clears its schedule (simulated)', async () => {
    const out = await h.ok('M38.A09', { postId: 'post-launch' })
    expect(out).toMatchObject({ status: 'published', scheduledAt: null, publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.row('SELECT status, scheduled_at FROM blog_posts WHERE id = ?', 'post-launch')).toEqual({ status: 'published', scheduled_at: null })
  })
  it('M38.A09 rejects posts without author, already published posts and unknown ids', async () => {
    expect((await h.fail('M38.A09', { postId: 'post-orphan' })).reason).toBe('not_publishable')
    expect((await h.fail('M38.A09', { postId: 'post-welcome' })).reason).toBe('already_published')
    expect((await h.fail('M38.A09', { postId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M38.A09', {})).issues?.[0]?.path).toBe('postId')
  })

  it('M38.A10 unpublishes a published post and cancels a schedule', async () => {
    await h.ok('M38.A10', { postId: 'post-welcome' })
    await h.ok('M38.A10', { postId: 'post-launch' })
    expect(h.db.all('SELECT id, status, scheduled_at FROM blog_posts WHERE id IN (?, ?) ORDER BY id', 'post-launch', 'post-welcome')).toEqual([
      { id: 'post-launch', status: 'unpublished', scheduled_at: null },
      { id: 'post-welcome', status: 'unpublished', scheduled_at: null },
    ])
  })
  it('M38.A10 rejects drafts and unknown ids', async () => {
    expect((await h.fail('M38.A10', { postId: 'post-tips' })).reason).toBe('not_published')
    expect((await h.fail('M38.A10', { postId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M38.A10', { postId: '' })).issues?.[0]?.path).toBe('postId')
  })
  guardInvalidCoverage('M38')
})

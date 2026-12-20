import { z } from 'zod'
import type { BlogPost } from '../domain/types.js'
import type { Repos } from '../storage/repos/index.js'
import { defineModule } from '../registry/index.js'
import { actFor, conflict, ExpectedVersion, Id, invalid, Limit, matches, need, notFound, newId, nowIso, Offset, paginate, parseJsonArray, patchRow, SeoDescription, SeoTitle, Slug, slugify, withRepos } from './_web/shared.js'

const M = 'M38'
const act = actFor(M)

const Category = z.string().trim().toLowerCase().min(1).max(40)
const PostOut = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  body: z.string(),
  excerpt: z.string().nullable(),
  authorId: z.string().nullable(),
  status: z.enum(['draft', 'scheduled', 'published', 'unpublished']),
  categories: z.array(z.string()),
  coverAssetId: z.string().nullable(),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  version: z.number(),
})
/** Every category must exist in blog_categories. Unknown slugs return not_found with the offending IDs. */
function checkCategories(r: Repos, categories: string[]): string[] {
  const unique = [...new Set(categories)]
  const known = new Set(r.blogCategories.list({}).map((c) => c.slug))
  const unknown = unique.filter((c) => !known.has(c))
  if (unknown.length > 0) throw notFound('Blog category', unknown.join(', '))
  return unique
}
const toOut = (p: BlogPost): z.input<typeof PostOut> => ({
  id: p.id, title: p.title, slug: p.slug, body: p.body, excerpt: p.excerpt, authorId: p.authorId, status: p.status,
  categories: parseJsonArray<string>(p.categories), coverAssetId: p.coverAssetId, seoTitle: p.seoTitle, seoDescription: p.seoDescription,
  scheduledAt: p.scheduledAt, publishedAt: p.publishedAt, version: p.version,
})

export default defineModule({
  id: M,
  name: 'Blogs',
  description: 'Manage articles and editorial publishing.',
  actions: [
    act(1, 'Create blog post', 'Create a draft post. The slug defaults to the title.', ['write'],
      z.object({ title: z.string().trim().min(1).max(160), slug: Slug.optional(), body: z.string().min(1).max(50000), excerpt: z.string().trim().max(300).optional(), authorId: Id.optional(), categories: z.array(Category).max(10).optional() }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const slug = i.slug ?? slugify(i.title)
        if (!slug) throw invalid('Give a slug: the title has no usable characters.', { field: 'slug' })
        if (i.authorId) {
          const u = need(r.users.get(i.authorId), 'User', i.authorId)
          if (!u.active) throw invalid('The author is inactive.', { authorId: i.authorId })
        }
        const categories = checkCategories(r, i.categories ?? [])
        if (r.blogPosts.find({ slug })) throw conflict('conflict', `Slug ${slug} is already used by another post.`)
        return toOut(r.blogPosts.insert({ id: newId('post'), title: i.title, slug, body: i.body, excerpt: i.excerpt ?? null, authorId: i.authorId ?? null, status: 'draft', categories: JSON.stringify(categories), coverAssetId: null, seoTitle: null, seoDescription: null, scheduledAt: null, publishedAt: null }))
      })),
    act(2, 'Get blog post', 'Return a post with its author and cover asset.', ['read'],
      z.object({ postId: Id }),
      PostOut.extend({
        author: z.object({ id: z.string(), name: z.string(), email: z.string(), active: z.boolean() }).nullable(),
        coverAsset: z.object({ id: z.string(), name: z.string(), altText: z.string().nullable() }).nullable(),
      }),
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.blogPosts.get(i.postId), 'Blog post', i.postId)
        const a = p.authorId ? r.users.get(p.authorId) : undefined
        const c = p.coverAssetId ? r.mediaAssets.get(p.coverAssetId) : undefined
        return { ...toOut(p), author: a ? { id: a.id, name: a.name, email: a.email, active: a.active } : null, coverAsset: c ? { id: c.id, name: c.name, altText: c.altText } : null }
      })),
    act(3, 'Search blog posts', 'Search posts by text, status, author or category. An empty result is valid.', ['read'],
      z.object({ query: z.string().trim().max(100).optional(), status: z.enum(['draft', 'scheduled', 'published', 'unpublished']).optional(), authorId: Id.optional(), category: Category.optional(), limit: Limit, offset: Offset }),
      z.object({ posts: z.array(PostOut.pick({ id: true, title: true, slug: true, status: true, authorId: true, categories: true })), total: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const where: { status?: BlogPost['status']; authorId?: string } = {}
        if (i.status) where.status = i.status
        if (i.authorId) where.authorId = i.authorId
        const rows = r.blogPosts.list({ where, orderBy: 'title' }).filter((p) => matches(i.query, p.title, p.slug, p.excerpt) && (!i.category || parseJsonArray<string>(p.categories).includes(i.category)))
        const { items, total } = paginate(rows, i.limit, i.offset)
        return { total, posts: items.map((p) => ({ id: p.id, title: p.title, slug: p.slug, status: p.status, authorId: p.authorId, categories: parseJsonArray<string>(p.categories) })) }
      })),
    act(4, 'Update blog post', 'Change title, body, excerpt or cover asset of a post.', ['write'],
      z.object({ postId: Id, title: z.string().trim().min(1).max(160).optional(), body: z.string().min(1).max(50000).optional(), excerpt: z.string().trim().max(300).nullable().optional(), coverAssetId: Id.nullable().optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.title !== undefined || v.body !== undefined || v.excerpt !== undefined || v.coverAssetId !== undefined, { message: 'give at least one field to change', path: ['title'] }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        if (i.coverAssetId) need(r.mediaAssets.get(i.coverAssetId), 'Media asset', i.coverAssetId)
        const patch: Partial<Pick<BlogPost, 'title' | 'body' | 'excerpt' | 'coverAssetId'>> = {}
        if (i.title !== undefined) patch.title = i.title
        if (i.body !== undefined) patch.body = i.body
        if (i.excerpt !== undefined) patch.excerpt = i.excerpt
        if (i.coverAssetId !== undefined) patch.coverAssetId = i.coverAssetId
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, patch))
      })),
    act(5, 'Assign post author', 'Set the author of a post to an active user.', ['write'],
      z.object({ postId: Id, authorId: Id, expectedVersion: ExpectedVersion }),
      PostOut.extend({ authorName: z.string() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const u = need(r.users.get(i.authorId), 'User', i.authorId)
        if (!u.active) throw invalid('The author is inactive.', { authorId: i.authorId })
        return { ...toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, { authorId: u.id })), authorName: u.name }
      })),
    act(6, 'Set post categories', 'Replace the categories of a post. Duplicates are removed.', ['write'],
      z.object({ postId: Id, categories: z.array(Category).max(10), expectedVersion: ExpectedVersion }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.blogPosts.get(i.postId), 'Blog post', i.postId)
        const categories = checkCategories(r, i.categories)
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, { categories: JSON.stringify(categories) }))
      })),
    act(7, 'Set post SEO metadata', 'Set SEO title and description for a post. Null clears a value.', ['write'],
      z.object({ postId: Id, seoTitle: SeoTitle.nullable().optional(), seoDescription: SeoDescription.nullable().optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.seoTitle !== undefined || v.seoDescription !== undefined, { message: 'give seoTitle or seoDescription', path: ['seoTitle'] }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const patch: { seoTitle?: string | null; seoDescription?: string | null } = {}
        if (i.seoTitle !== undefined) patch.seoTitle = i.seoTitle
        if (i.seoDescription !== undefined) patch.seoDescription = i.seoDescription
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, patch))
      })),
    act(8, 'Schedule post publication', 'Simulated schedule. Records a future publication time locally. Nothing is sent. Needs an author.', ['external'],
      z.object({ postId: Id, scheduledAt: z.iso.datetime(), expectedVersion: ExpectedVersion }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.blogPosts.get(i.postId), 'Blog post', i.postId)
        if (p.status === 'published') throw conflict('already_published', 'The post is already published.')
        if (!p.authorId) throw conflict('not_publishable', 'The post is not ready to schedule. Missing: author.', { missing: ['authorId'] })
        const at = new Date(i.scheduledAt)
        if (at.getTime() <= ctx.clock.now().getTime()) throw invalid('scheduledAt must be in the future.', { field: 'scheduledAt' })
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, { status: 'scheduled', scheduledAt: at.toISOString() }))
      })),
    act(9, 'Publish post', 'Simulated publish. Marks the post as published locally. Needs an author.', ['write', 'external'],
      z.object({ postId: Id, expectedVersion: ExpectedVersion }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.blogPosts.get(i.postId), 'Blog post', i.postId)
        if (p.status === 'published') throw conflict('already_published', 'The post is already published.')
        if (!p.authorId) throw conflict('not_publishable', 'The post is not ready to publish. Missing: author.', { missing: ['authorId'] })
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, { status: 'published', publishedAt: nowIso(ctx), scheduledAt: null }))
      })),
    act(10, 'Unpublish post', 'Simulated takedown. Marks a published or scheduled post as unpublished locally.', ['destructive', 'external'],
      z.object({ postId: Id, expectedVersion: ExpectedVersion }),
      PostOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.blogPosts.get(i.postId), 'Blog post', i.postId)
        if (p.status !== 'published' && p.status !== 'scheduled') throw conflict('not_published', 'The post is not published or scheduled.')
        return toOut(patchRow(r.blogPosts, 'Blog post', i.postId, i.expectedVersion, { status: 'unpublished', scheduledAt: null }))
      })),
  ],
})

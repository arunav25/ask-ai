import { z } from 'zod'
import { type BlogPost, POST_STATUSES, SLUG_RE, parseJson } from '../domain/batchF.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'
import { dedupe, hasSeo, mergeSeo, readSeo, seoIn, seoOut, slug, slugOr } from './_content.js'

const M = 'M38'
const title = z.string().trim().min(1).max(200)
const category = z.string().trim().toLowerCase().min(1).max(40).regex(SLUG_RE, 'Use lowercase letters, digits and dashes')
const postOut = z.object({
  id: z.string(), version: z.number().int(), title: z.string(), slug: z.string(), status: z.enum(POST_STATUSES), authorUserId: z.string(),
  categories: z.array(z.string()), scheduledFor: z.string().nullable(), publishedAt: z.string().nullable(),
})
const toPost = (p: BlogPost) => ({
  id: p.id, version: p.version, title: p.title, slug: p.slug, status: p.status, authorUserId: p.authorUserId,
  categories: parseJson<string[]>(p.categoriesJson, []), scheduledFor: p.scheduledFor, publishedAt: p.publishedAt,
})

type R = ReturnType<typeof kit>['r']
function activeAuthor(r: R, userId: string, field: string) {
  const u = need(r.users, userId, field)
  if (!u.active) throw invalid('author_inactive', 'The author must be an active user.', { field })
  return u
}
function assertSlugFree(r: R, s: string, exceptId?: string): void {
  const hit = r.blogPosts.find({ slug: s })
  if (hit && hit.id !== exceptId) throw invalid('slug_taken', 'Another post already uses this slug.', { field: 'slug' })
}

export default defineModule({
  id: M,
  name: 'Blogs',
  description: 'Write, categorize, schedule and publish blog posts.',
  actions: [
    defineAction({
      id: 'M38.A01', moduleId: M, name: 'Create blog post',
      description: 'Create a draft blog post for an active author. The slug comes from the title when not given.',
      input: z.strictObject({ title, slug: slug.optional(), excerpt: z.string().max(500).optional(), body: z.string().max(50000).optional(), authorUserId: id, categories: z.array(category).max(10).optional() }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          activeAuthor(r, input.authorUserId, 'authorUserId')
          const s = slugOr(input.slug, input.title)
          assertSlugFree(r, s)
          return toPost(r.blogPosts.insert({
            title: input.title, slug: s, excerpt: input.excerpt ?? '', body: input.body ?? '', status: 'draft', authorUserId: input.authorUserId,
            categoriesJson: JSON.stringify(dedupe(input.categories ?? []).sort()), seoJson: '{}', coverAssetId: null, scheduledFor: null, publishedAt: null,
          }))
        })
      },
    }),
    defineAction({
      id: 'M38.A02', moduleId: M, name: 'Get blog post',
      description: 'Get a blog post with its body, author, cover image and SEO metadata.',
      input: z.strictObject({ postId: id }),
      output: postOut.extend({
        excerpt: z.string(), body: z.string(), seo: seoOut,
        author: z.object({ id: z.string(), name: z.string(), active: z.boolean() }).nullable(),
        coverAsset: z.object({ id: z.string(), fileName: z.string(), altText: z.string() }).nullable(),
      }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const p = need(r.blogPosts, input.postId, 'postId')
        const u = r.users.get(p.authorUserId)
        const a = p.coverAssetId ? r.mediaAssets.get(p.coverAssetId) : undefined
        return {
          ...toPost(p), excerpt: p.excerpt, body: p.body, seo: readSeo(p.seoJson),
          author: u ? { id: u.id, name: u.name, active: u.active } : null,
          coverAsset: a ? { id: a.id, fileName: a.fileName, altText: a.altText } : null,
        }
      },
    }),
    defineAction({
      id: 'M38.A03', moduleId: M, name: 'Search blog posts',
      description: 'Search blog posts by text, status, author and category.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), status: z.enum(POST_STATUSES).optional(), authorUserId: id.optional(), category: category.optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), title: z.string(), slug: z.string(), status: z.enum(POST_STATUSES), authorUserId: z.string(), authorName: z.string().nullable() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("(t.title LIKE ? ESCAPE '\\' OR t.excerpt LIKE ? ESCAPE '\\')"); const l = like(input.query); params.push(l, l) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        if (input.authorUserId) { where.push('t.author_user_id = ?'); params.push(input.authorUserId) }
        if (input.category) { where.push("t.categories_json LIKE ? ESCAPE '\\'"); params.push(like(JSON.stringify(input.category))) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.title AS title, t.slug AS slug, t.status AS status, t.author_user_id AS authorUserId, (SELECT u.name FROM users u WHERE u.id = t.author_user_id) AS authorName',
          from: 'blog_posts t', where, params, order: 't.title, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M38.A04', moduleId: M, name: 'Update blog post',
      description: 'Change the title, slug, excerpt, body or cover image of a blog post. Use a null cover to clear it.',
      input: z.strictObject({ postId: id, title: title.optional(), slug: slug.optional(), excerpt: z.string().max(500).optional(), body: z.string().max(50000).optional(), coverAssetId: id.nullable().optional(), expectedVersion: ver })
        .refine((v) => [v.title, v.slug, v.excerpt, v.body, v.coverAssetId].some((x) => x !== undefined), { message: 'Give at least one field to change', path: ['title'] }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (input.slug !== undefined) assertSlugFree(r, input.slug, p.id)
          if (input.coverAssetId) need(r.mediaAssets, input.coverAssetId, 'coverAssetId')
          return toPost(patch(r.blogPosts, p, input.expectedVersion, {
            ...(input.title !== undefined && { title: input.title }), ...(input.slug !== undefined && { slug: input.slug }),
            ...(input.excerpt !== undefined && { excerpt: input.excerpt }), ...(input.body !== undefined && { body: input.body }),
            ...(input.coverAssetId !== undefined && { coverAssetId: input.coverAssetId }),
          }))
        })
      },
    }),
    defineAction({
      id: 'M38.A05', moduleId: M, name: 'Assign post author',
      description: 'Assign an active user as the author of a blog post.',
      input: z.strictObject({ postId: id, authorUserId: id, expectedVersion: ver }),
      output: postOut.extend({ authorName: z.string() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          const u = activeAuthor(r, input.authorUserId, 'authorUserId')
          return { ...toPost(patch(r.blogPosts, p, input.expectedVersion, { authorUserId: u.id })), authorName: u.name }
        })
      },
    }),
    defineAction({
      id: 'M38.A06', moduleId: M, name: 'Set post categories',
      description: 'Replace the categories of a blog post. An empty list clears them.',
      input: z.strictObject({ postId: id, categories: z.array(category).max(10), expectedVersion: ver }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          return toPost(patch(r.blogPosts, p, input.expectedVersion, { categoriesJson: JSON.stringify(dedupe(input.categories).sort()) }))
        })
      },
    }),
    defineAction({
      id: 'M38.A07', moduleId: M, name: 'Set post SEO metadata',
      description: 'Set SEO title, description, canonical URL and noindex for a blog post. Omitted fields keep their value.',
      input: z.strictObject({ postId: id, ...seoIn, expectedVersion: ver })
        .refine((v) => hasSeo({ title: v.title, description: v.description, canonicalUrl: v.canonicalUrl, noIndex: v.noIndex }), { message: 'Give at least one SEO field', path: ['title'] }),
      output: z.object({ postId: z.string(), postVersion: z.number().int(), seo: seoOut }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          const json = mergeSeo(p.seoJson, { title: input.title, description: input.description, canonicalUrl: input.canonicalUrl, noIndex: input.noIndex })
          const bumped = patch(r.blogPosts, p, input.expectedVersion, { seoJson: json })
          return { postId: p.id, postVersion: bumped.version, seo: readSeo(json) }
        })
      },
    }),
    defineAction({
      id: 'M38.A08', moduleId: M, name: 'Schedule post publication',
      description: 'Schedule a post to publish at a future time. Simulated: only a local record changes and nothing is published by this call.',
      input: z.strictObject({ postId: id, scheduledFor: iso, expectedVersion: ver }),
      output: postOut,
      // external: commits the post to go public later.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, now } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (p.status === 'published') throw invalid('already_published', 'The post is already published.')
          if (Date.parse(input.scheduledFor) <= now().getTime()) throw invalid('schedule_in_past', 'Pick a time in the future.', { field: 'scheduledFor' })
          if (!p.body.trim()) throw invalid('empty_body', 'The post needs a body before it can be scheduled.')
          return toPost(patch(r.blogPosts, p, input.expectedVersion, { status: 'scheduled', scheduledFor: new Date(input.scheduledFor).toISOString() }))
        })
      },
    }),
    defineAction({
      id: 'M38.A09', moduleId: M, name: 'Publish post',
      description: 'Publish a blog post now. It needs a body and an active author. Simulated: only a local record changes.',
      input: z.strictObject({ postId: id, expectedVersion: ver }),
      output: postOut,
      // external: publishing makes the post visible to the public.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso: now } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (p.status === 'published') return toPost(p)
          if (!p.body.trim()) throw invalid('empty_body', 'The post needs a body before it can be published.')
          activeAuthor(r, p.authorUserId, 'authorUserId')
          return toPost(patch(r.blogPosts, p, input.expectedVersion, { status: 'published', publishedAt: now(), scheduledFor: null }))
        })
      },
    }),
    defineAction({
      id: 'M38.A10', moduleId: M, name: 'Unpublish post',
      description: 'Take a published post offline, or cancel a scheduled one back to draft. Simulated: only a local record changes.',
      input: z.strictObject({ postId: id, expectedVersion: ver }),
      output: postOut,
      // destructive: visitors lose access, or a scheduled release is cancelled.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.blogPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (p.status === 'published') return toPost(patch(r.blogPosts, p, input.expectedVersion, { status: 'unpublished' }))
          if (p.status === 'scheduled') return toPost(patch(r.blogPosts, p, input.expectedVersion, { status: 'draft', scheduledFor: null }))
          throw invalid('not_published', 'Only a published or scheduled post can be unpublished.')
        })
      },
    }),
  ],
})

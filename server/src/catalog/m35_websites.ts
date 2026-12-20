import { z } from 'zod'
import { type NavItem, SITE_STATUSES, type Website, parseJson } from '../domain/batchF.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'
import { hasSeo, mergeSeo, name, readSeo, seoIn, seoOut, slug, slugOr } from './_content.js'

const M = 'M35'
const siteOut = z.object({
  id: z.string(), version: z.number().int(), name: z.string(), domain: z.string().nullable(),
  status: z.enum(SITE_STATUSES), homePageId: z.string().nullable(), publishedAt: z.string().nullable(),
})
const toSite = (w: Website) => ({ id: w.id, version: w.version, name: w.name, domain: w.domain, status: w.status, homePageId: w.homePageId, publishedAt: w.publishedAt })
const pageOut = z.object({ id: z.string(), title: z.string(), slug: z.string(), position: z.number().int(), landingPageId: z.string().nullable() })
const navItemIn = z.strictObject({ label: z.string().trim().min(1).max(60), pageId: id.optional(), url: z.url().max(300).optional() })
  .refine((v) => (v.pageId === undefined) !== (v.url === undefined), { message: 'Give either pageId or url', path: ['pageId'] })
const domain = z.string().trim().toLowerCase().regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Use a host name such as www.example.com').max(253)

export default defineModule({
  id: M,
  name: 'Websites',
  description: 'Manage sites and their page collections.',
  actions: [
    defineAction({
      id: 'M35.A01', moduleId: M, name: 'Create website',
      description: 'Create a draft website with a unique name and an optional domain.',
      input: z.strictObject({ name, domain: domain.optional() }),
      output: siteOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => toSite(r.websites.insert({ name: input.name, domain: input.domain ?? null, status: 'draft', homePageId: null, navigationJson: '[]', seoJson: '{}', publishedAt: null })))
      },
    }),
    defineAction({
      id: 'M35.A02', moduleId: M, name: 'Get website settings',
      description: 'Get a website with its pages, navigation and SEO defaults.',
      input: z.strictObject({ websiteId: id }),
      output: siteOut.extend({ pages: z.array(pageOut), navigation: z.array(z.object({ label: z.string(), pageId: z.string().optional(), url: z.string().optional() })), seo: seoOut }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const w = need(r.websites, input.websiteId, 'websiteId')
        const pages = r.websitePages.list({ where: { websiteId: w.id }, orderBy: 'position' }).map((p) => ({ id: p.id, title: p.title, slug: p.slug, position: p.position, landingPageId: p.landingPageId }))
        return { ...toSite(w), pages, navigation: parseJson<NavItem[]>(w.navigationJson, []), seo: readSeo(w.seoJson) }
      },
    }),
    defineAction({
      id: 'M35.A03', moduleId: M, name: 'List websites',
      description: 'List websites by name text and status, with page counts.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), status: z.enum(SITE_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), name: z.string(), domain: z.string().nullable(), status: z.enum(SITE_STATUSES), pageCount: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("t.name LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.name AS name, t.domain AS domain, t.status AS status, (SELECT COUNT(*) FROM website_pages p WHERE p.website_id = t.id) AS pageCount',
          from: 'websites t', where, params, order: 't.name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M35.A04', moduleId: M, name: 'Rename website',
      description: 'Change the name of a website. Names stay unique.',
      input: z.strictObject({ websiteId: id, name, expectedVersion: ver }),
      output: siteOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          return toSite(patch(r.websites, w, input.expectedVersion, { name: input.name }))
        })
      },
    }),
    defineAction({
      id: 'M35.A05', moduleId: M, name: 'Add website page',
      description: 'Append a page to a website, optionally backed by a landing page.',
      input: z.strictObject({ websiteId: id, title: name, slug: slug.optional(), landingPageId: id.optional(), expectedVersion: ver }),
      output: z.object({ page: pageOut, websiteVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          if (input.landingPageId) need(r.landingPages, input.landingPageId, 'landingPageId')
          const s = slugOr(input.slug, input.title)
          const existing = r.websitePages.list({ where: { websiteId: w.id } })
          if (existing.some((p) => p.slug === s)) throw invalid('slug_taken', 'A page with this slug already exists on the site.', { field: 'slug' })
          const p = r.websitePages.insert({ websiteId: w.id, title: input.title, slug: s, landingPageId: input.landingPageId ?? null, position: Math.max(0, ...existing.map((x) => x.position)) + 1 })
          const bumped = patch(r.websites, w, input.expectedVersion, {})
          return { page: { id: p.id, title: p.title, slug: p.slug, position: p.position, landingPageId: p.landingPageId }, websiteVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M35.A06', moduleId: M, name: 'Set website home page',
      description: 'Choose which page of a website is its home page.',
      input: z.strictObject({ websiteId: id, pageId: id, expectedVersion: ver }),
      output: siteOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          const p = need(r.websitePages, input.pageId, 'pageId')
          if (p.websiteId !== w.id) throw invalid('page_not_in_website', 'The page belongs to another website.', { field: 'pageId' })
          return toSite(patch(r.websites, w, input.expectedVersion, { homePageId: p.id }))
        })
      },
    }),
    defineAction({
      id: 'M35.A07', moduleId: M, name: 'Update site navigation',
      description: 'Replace the navigation menu with links to site pages or external URLs.',
      input: z.strictObject({ websiteId: id, items: z.array(navItemIn).max(20), expectedVersion: ver }),
      output: z.object({ websiteId: z.string(), websiteVersion: z.number().int(), items: z.array(z.object({ label: z.string(), pageId: z.string().optional(), url: z.string().optional() })) }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          const own = new Set(r.websitePages.list({ where: { websiteId: w.id } }).map((p) => p.id))
          input.items.forEach((it, i) => {
            if (it.pageId && !own.has(it.pageId)) throw invalid('page_not_in_website', 'A navigation item points to a page of another website or an unknown page.', { field: `items.${i}.pageId` })
          })
          const items: NavItem[] = input.items.map((it) => (it.pageId ? { label: it.label, pageId: it.pageId } : { label: it.label, url: it.url! }))
          const bumped = patch(r.websites, w, input.expectedVersion, { navigationJson: JSON.stringify(items) })
          return { websiteId: w.id, websiteVersion: bumped.version, items }
        })
      },
    }),
    defineAction({
      id: 'M35.A08', moduleId: M, name: 'Set site SEO defaults',
      description: 'Set default SEO title, description, canonical URL and noindex for a site. Omitted fields keep their value.',
      input: z.strictObject({ websiteId: id, ...seoIn, expectedVersion: ver })
        .refine((v) => hasSeo({ title: v.title, description: v.description, canonicalUrl: v.canonicalUrl, noIndex: v.noIndex }), { message: 'Give at least one SEO field', path: ['title'] }),
      output: z.object({ websiteId: z.string(), websiteVersion: z.number().int(), seo: seoOut }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          const json = mergeSeo(w.seoJson, { title: input.title, description: input.description, canonicalUrl: input.canonicalUrl, noIndex: input.noIndex })
          const bumped = patch(r.websites, w, input.expectedVersion, { seoJson: json })
          return { websiteId: w.id, websiteVersion: bumped.version, seo: readSeo(json) }
        })
      },
    }),
    defineAction({
      id: 'M35.A09', moduleId: M, name: 'Publish website',
      description: 'Publish a website. It needs a home page, and linked landing pages must be published. Simulated: only a local record changes.',
      input: z.strictObject({ websiteId: id, expectedVersion: ver }),
      output: siteOut,
      // external: publishing makes the site visible to the public.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          if (w.status === 'published') return toSite(w)
          if (!w.homePageId) throw invalid('no_home_page', 'Set a home page before publishing.')
          const blocking = r.websitePages.list({ where: { websiteId: w.id } })
            .filter((p) => p.landingPageId && r.landingPages.get(p.landingPageId)?.status !== 'published')
            .map((p) => p.id)
          if (blocking.length) throw invalid('unpublished_landing_pages', 'Some pages use landing pages that are not published.', { pageIds: blocking })
          return toSite(patch(r.websites, w, input.expectedVersion, { status: 'published', publishedAt: iso() }))
        })
      },
    }),
    defineAction({
      id: 'M35.A10', moduleId: M, name: 'Unpublish website',
      description: 'Take a published website offline. Content is kept. Simulated: only a local record changes.',
      input: z.strictObject({ websiteId: id, expectedVersion: ver }),
      output: siteOut,
      // destructive: visitors lose access to the site.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const w = need(r.websites, input.websiteId, 'websiteId')
          checkVersion(w, input.expectedVersion)
          if (w.status !== 'published') throw invalid('not_published', 'Only a published website can be unpublished.')
          return toSite(patch(r.websites, w, input.expectedVersion, { status: 'unpublished' }))
        })
      },
    }),
  ],
})

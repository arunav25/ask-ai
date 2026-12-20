import { z } from 'zod'
import { type LandingPage, PAGE_STATUSES, SECTION_KINDS } from '../domain/batchF.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'
import { hasSeo, mergeSeo, name, readSeo, seoIn, seoOut, slug, slugOr } from './_content.js'

const M = 'M37'
const pageOut = z.object({
  id: z.string(), version: z.number().int(), name: z.string(), slug: z.string(), title: z.string(),
  status: z.enum(PAGE_STATUSES), formId: z.string().nullable(), publishedAt: z.string().nullable(),
})
const toPage = (p: LandingPage) => ({ id: p.id, version: p.version, name: p.name, slug: p.slug, title: p.title, status: p.status, formId: p.formId, publishedAt: p.publishedAt })
const sectionOut = z.object({ id: z.string(), kind: z.enum(SECTION_KINDS), heading: z.string(), body: z.string(), position: z.number().int(), mediaAssetId: z.string().nullable() })
const sectionsOf = (r: ReturnType<typeof kit>['r'], pageId: string) =>
  r.pageSections.list({ where: { landingPageId: pageId }, orderBy: 'position' }).map((s) => ({ id: s.id, kind: s.kind, heading: s.heading, body: s.body, position: s.position, mediaAssetId: s.mediaAssetId }))
const text = z.string().max(5000)

function assertSlugFree(r: ReturnType<typeof kit>['r'], s: string, exceptId?: string): void {
  const hit = r.landingPages.find({ slug: s })
  if (hit && hit.id !== exceptId) throw invalid('slug_taken', 'Another landing page already uses this slug.', { field: 'slug' })
}

export default defineModule({
  id: M,
  name: 'Landing Pages',
  description: 'Author landing pages with sections, forms and SEO.',
  actions: [
    defineAction({
      id: 'M37.A01', moduleId: M, name: 'Create landing page',
      description: 'Create a draft landing page. The slug comes from the name when not given.',
      input: z.strictObject({ name, slug: slug.optional(), title: z.string().trim().max(200).optional(), formId: id.optional() }),
      output: pageOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          if (input.formId) need(r.forms, input.formId, 'formId')
          const s = slugOr(input.slug, input.name)
          assertSlugFree(r, s)
          return toPage(r.landingPages.insert({ name: input.name, slug: s, title: input.title ?? input.name, status: 'draft', formId: input.formId ?? null, seoJson: '{}', publishedAt: null }))
        })
      },
    }),
    defineAction({
      id: 'M37.A02', moduleId: M, name: 'Get landing page',
      description: 'Get a landing page with its ordered sections, attached form and SEO metadata.',
      input: z.strictObject({ pageId: id }),
      output: pageOut.extend({
        sections: z.array(sectionOut), seo: seoOut,
        form: z.object({ id: z.string(), name: z.string(), status: z.string() }).nullable(),
      }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const p = need(r.landingPages, input.pageId, 'pageId')
        const f = p.formId ? r.forms.get(p.formId) : undefined
        return { ...toPage(p), sections: sectionsOf(r, p.id), seo: readSeo(p.seoJson), form: f ? { id: f.id, name: f.name, status: f.status } : null }
      },
    }),
    defineAction({
      id: 'M37.A03', moduleId: M, name: 'Search landing pages',
      description: 'Search landing pages by text in name, title or slug, by status and by attached form.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), status: z.enum(PAGE_STATUSES).optional(), formId: id.optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), name: z.string(), slug: z.string(), status: z.enum(PAGE_STATUSES), formId: z.string().nullable(), sectionCount: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) {
          where.push("(t.name LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR t.slug LIKE ? ESCAPE '\\')")
          const l = like(input.query); params.push(l, l, l)
        }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        if (input.formId) { where.push('t.form_id = ?'); params.push(input.formId) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.name AS name, t.slug AS slug, t.status AS status, t.form_id AS formId, (SELECT COUNT(*) FROM page_sections s WHERE s.landing_page_id = t.id) AS sectionCount',
          from: 'landing_pages t', where, params, order: 't.name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M37.A04', moduleId: M, name: 'Update page content',
      description: 'Change the name, title or slug of a landing page.',
      input: z.strictObject({ pageId: id, name: name.optional(), title: z.string().trim().max(200).optional(), slug: slug.optional(), expectedVersion: ver })
        .refine((v) => v.name !== undefined || v.title !== undefined || v.slug !== undefined, { message: 'Give a name, title or slug', path: ['name'] }),
      output: pageOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          if (input.slug !== undefined) assertSlugFree(r, input.slug, p.id)
          return toPage(patch(r.landingPages, p, input.expectedVersion, {
            ...(input.name !== undefined && { name: input.name }), ...(input.title !== undefined && { title: input.title }), ...(input.slug !== undefined && { slug: input.slug }),
          }))
        })
      },
    }),
    defineAction({
      id: 'M37.A05', moduleId: M, name: 'Add page section',
      description: 'Append a section (hero, text, image, cta or form) to a landing page.',
      input: z.strictObject({ pageId: id, kind: z.enum(SECTION_KINDS), heading: z.string().trim().max(200).optional(), body: text.optional(), mediaAssetId: id.optional(), expectedVersion: ver }),
      output: z.object({ section: sectionOut, pageVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          if (input.mediaAssetId) need(r.mediaAssets, input.mediaAssetId, 'mediaAssetId')
          if (input.kind === 'form' && !p.formId) throw invalid('no_form_attached', 'Attach a form to the page before adding a form section.')
          if (input.kind === 'image' && !input.mediaAssetId) throw invalid('media_required', 'An image section needs a media asset.', { field: 'mediaAssetId' })
          const last = Math.max(0, ...r.pageSections.list({ where: { landingPageId: p.id } }).map((s) => s.position))
          const s = r.pageSections.insert({ landingPageId: p.id, kind: input.kind, heading: input.heading ?? '', body: input.body ?? '', position: last + 1, mediaAssetId: input.mediaAssetId ?? null })
          const bumped = patch(r.landingPages, p, input.expectedVersion, {})
          return { section: { id: s.id, kind: s.kind, heading: s.heading, body: s.body, position: s.position, mediaAssetId: s.mediaAssetId }, pageVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M37.A06', moduleId: M, name: 'Reorder page sections',
      description: 'Set the order of all sections of a landing page from a full list of section IDs.',
      input: z.strictObject({ pageId: id, sectionIds: z.array(id).min(1).max(100), expectedVersion: ver }),
      output: z.object({ sections: z.array(sectionOut), pageVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          const current = r.pageSections.list({ where: { landingPageId: p.id } })
          const given = new Set(input.sectionIds)
          if (given.size !== input.sectionIds.length || given.size !== current.length || !current.every((s) => given.has(s.id))) {
            throw invalid('not_a_permutation', 'sectionIds must list every section of the page exactly once.')
          }
          const byId = new Map(current.map((s) => [s.id, s]))
          input.sectionIds.forEach((sid, i) => {
            const s = byId.get(sid)!
            if (s.position !== i + 1) r.pageSections.update(s.id, s.version, { position: i + 1 })
          })
          const bumped = patch(r.landingPages, p, input.expectedVersion, {})
          return { sections: sectionsOf(r, p.id), pageVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M37.A07', moduleId: M, name: 'Attach form to page',
      description: 'Attach a published form from the forms module to a landing page.',
      input: z.strictObject({ pageId: id, formId: id, expectedVersion: ver }),
      output: pageOut.extend({ form: z.object({ id: z.string(), name: z.string(), status: z.string() }) }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          const f = need(r.forms, input.formId, 'formId')
          if (f.status !== 'published') throw invalid('form_not_published', 'Only a published form can be attached.', { field: 'formId' })
          const updated = patch(r.landingPages, p, input.expectedVersion, { formId: f.id })
          return { ...toPage(updated), form: { id: f.id, name: f.name, status: f.status } }
        })
      },
    }),
    defineAction({
      id: 'M37.A08', moduleId: M, name: 'Set page SEO metadata',
      description: 'Set SEO title, description, canonical URL and noindex for a landing page. Omitted fields keep their value.',
      input: z.strictObject({ pageId: id, ...seoIn, expectedVersion: ver })
        .refine((v) => hasSeo({ title: v.title, description: v.description, canonicalUrl: v.canonicalUrl, noIndex: v.noIndex }), { message: 'Give at least one SEO field', path: ['title'] }),
      output: z.object({ pageId: z.string(), pageVersion: z.number().int(), seo: seoOut }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          const json = mergeSeo(p.seoJson, { title: input.title, description: input.description, canonicalUrl: input.canonicalUrl, noIndex: input.noIndex })
          const bumped = patch(r.landingPages, p, input.expectedVersion, { seoJson: json })
          return { pageId: p.id, pageVersion: bumped.version, seo: readSeo(json) }
        })
      },
    }),
    defineAction({
      id: 'M37.A09', moduleId: M, name: 'Publish landing page',
      description: 'Publish a landing page. It needs a section, and an attached form must be published. Simulated: only a local record changes.',
      input: z.strictObject({ pageId: id, expectedVersion: ver }),
      output: pageOut,
      // external: publishing makes the page visible to the public.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          if (p.status === 'published') return toPage(p)
          if (r.pageSections.count({ landingPageId: p.id }) === 0) throw invalid('no_sections', 'Add a section before publishing.')
          if (p.formId && r.forms.get(p.formId)?.status !== 'published') throw invalid('form_not_published', 'The attached form is not published.', { formId: p.formId })
          return toPage(patch(r.landingPages, p, input.expectedVersion, { status: 'published', publishedAt: iso() }))
        })
      },
    }),
    defineAction({
      id: 'M37.A10', moduleId: M, name: 'Unpublish landing page',
      description: 'Take a published landing page offline unless a published funnel or website uses it. Simulated: only a local record changes.',
      input: z.strictObject({ pageId: id, expectedVersion: ver }),
      output: pageOut,
      // destructive: visitors lose access to the page.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.landingPages, input.pageId, 'pageId')
          checkVersion(p, input.expectedVersion)
          if (p.status !== 'published') throw invalid('not_published', 'Only a published landing page can be unpublished.')
          const funnels = ctx.storage.all<{ id: string }>(
            `SELECT DISTINCT f.id AS id FROM funnel_steps s JOIN funnels f ON f.id = s.funnel_id WHERE s.landing_page_id = ? AND f.status = 'published' AND f.workspace_id = ? ORDER BY f.id`, p.id, ctx.workspace.id).map((x) => x.id)
          const sites = ctx.storage.all<{ id: string }>(
            `SELECT DISTINCT w.id AS id FROM website_pages wp JOIN websites w ON w.id = wp.website_id WHERE wp.landing_page_id = ? AND w.status = 'published' AND w.workspace_id = ? ORDER BY w.id`, p.id, ctx.workspace.id).map((x) => x.id)
          if (funnels.length || sites.length) throw invalid('in_use', 'A published funnel or website uses this page.', { funnelIds: funnels, websiteIds: sites })
          return toPage(patch(r.landingPages, p, input.expectedVersion, { status: 'unpublished' }))
        })
      },
    }),
  ],
})

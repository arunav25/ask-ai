import { z } from 'zod'
import type { LandingPage } from '../domain/types.js'
import { defineModule } from '../registry/index.js'
import { actFor, conflict, ExpectedVersion, Id, invalid, isPermutation, Limit, matches, need, newId, nowIso, Offset, paginate, patchRow, PublishStatus, SeoDescription, SeoTitle, Slug, withRepos } from './_web/shared.js'

const M = 'M37'
const act = actFor(M)

const SectionKind = z.enum(['hero', 'features', 'testimonials', 'cta', 'text', 'faq'])
const PageOut = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string(),
  headline: z.string().nullable(),
  body: z.string().nullable(),
  status: PublishStatus,
  formId: z.string().nullable(),
  heroAssetId: z.string().nullable(),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  publishedAt: z.string().nullable(),
  version: z.number(),
})
const toOut = (p: LandingPage): z.input<typeof PageOut> => ({
  id: p.id, title: p.title, slug: p.slug, headline: p.headline, body: p.body, status: p.status, formId: p.formId,
  heroAssetId: p.heroAssetId, seoTitle: p.seoTitle, seoDescription: p.seoDescription, publishedAt: p.publishedAt, version: p.version,
})
const SectionOut = z.object({ id: z.string(), position: z.number(), kind: z.string(), content: z.string() })

export default defineModule({
  id: M,
  name: 'Landing Pages',
  description: 'Build and publish individual conversion pages.',
  actions: [
    act(1, 'Create landing page', 'Create a draft landing page with a unique slug.', ['write'],
      z.object({ title: z.string().trim().min(1).max(120), slug: Slug, headline: z.string().trim().max(200).optional(), body: z.string().max(20000).optional(), formId: Id.optional() }),
      PageOut,
      (i, ctx) => withRepos(ctx, (r) => {
        if (i.formId) need(r.forms.get(i.formId), 'Form', i.formId)
        if (r.landingPages.find({ slug: i.slug })) throw conflict('conflict', `Slug ${i.slug} is already used by another landing page.`)
        return toOut(r.landingPages.insert({ id: newId('lp'), title: i.title, slug: i.slug, headline: i.headline ?? null, body: i.body ?? null, status: 'draft', formId: i.formId ?? null, heroAssetId: null, seoTitle: null, seoDescription: null, publishedAt: null }))
      })),
    act(2, 'Get landing page', 'Return a landing page with its sections, attached form and the funnel steps and site pages that use it.', ['read'],
      z.object({ pageId: Id }),
      PageOut.extend({
        sections: z.array(SectionOut),
        form: z.object({ id: z.string(), name: z.string() }).nullable(),
        funnelSteps: z.array(z.object({ funnelId: z.string(), funnelName: z.string(), stepId: z.string(), position: z.number() })),
        sitePages: z.array(z.object({ websiteId: z.string(), pageId: z.string(), path: z.string() })),
      }),
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.landingPages.get(i.pageId), 'Landing page', i.pageId)
        const form = p.formId ? r.forms.get(p.formId) : undefined
        const funnelSteps = r.funnelSteps.list({ where: { landingPageId: p.id }, orderBy: 'funnelId' }).map((s) => ({ funnelId: s.funnelId, funnelName: r.funnels.get(s.funnelId)?.name ?? '', stepId: s.id, position: s.position }))
        return {
          ...toOut(p),
          sections: r.landingPageSections.list({ where: { pageId: p.id }, orderBy: 'position' }).map((s) => ({ id: s.id, position: s.position, kind: s.kind, content: s.content })),
          form: form ? { id: form.id, name: form.name } : null,
          funnelSteps,
          sitePages: r.sitePages.list({ where: { landingPageId: p.id }, orderBy: 'path' }).map((s) => ({ websiteId: s.websiteId, pageId: s.id, path: s.path })),
        }
      })),
    act(3, 'Search landing pages', 'Search landing pages by text in title, slug or headline, and by status. An empty result is valid.', ['read'],
      z.object({ query: z.string().trim().max(100).optional(), status: PublishStatus.optional(), limit: Limit, offset: Offset }),
      z.object({ pages: z.array(PageOut.pick({ id: true, title: true, slug: true, status: true, formId: true })), total: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const rows = r.landingPages.list({ where: i.status ? { status: i.status } : {}, orderBy: 'title' }).filter((p) => matches(i.query, p.title, p.slug, p.headline))
        const { items, total } = paginate(rows, i.limit, i.offset)
        return { total, pages: items.map((p) => ({ id: p.id, title: p.title, slug: p.slug, status: p.status, formId: p.formId })) }
      })),
    act(4, 'Update page content', 'Change title, headline, body or hero asset of a landing page.', ['write'],
      z.object({ pageId: Id, title: z.string().trim().min(1).max(120).optional(), headline: z.string().trim().max(200).nullable().optional(), body: z.string().max(20000).nullable().optional(), heroAssetId: Id.nullable().optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.title !== undefined || v.headline !== undefined || v.body !== undefined || v.heroAssetId !== undefined, { message: 'give at least one field to change', path: ['title'] }),
      PageOut,
      (i, ctx) => withRepos(ctx, (r) => {
        if (i.heroAssetId) need(r.mediaAssets.get(i.heroAssetId), 'Media asset', i.heroAssetId)
        const patch: Partial<Pick<LandingPage, 'title' | 'headline' | 'body' | 'heroAssetId'>> = {}
        if (i.title !== undefined) patch.title = i.title
        if (i.headline !== undefined) patch.headline = i.headline
        if (i.body !== undefined) patch.body = i.body
        if (i.heroAssetId !== undefined) patch.heroAssetId = i.heroAssetId
        return toOut(patchRow(r.landingPages, 'Landing page', i.pageId, i.expectedVersion, patch))
      })),
    act(5, 'Add page section', 'Add a section at a position (default: the end). Later sections shift down.', ['write'],
      z.object({ pageId: Id, kind: SectionKind, content: z.string().min(1).max(5000), position: z.number().int().min(1).optional() }),
      z.object({ pageId: z.string(), sections: z.array(SectionOut) }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.landingPages.get(i.pageId), 'Landing page', i.pageId)
        const existing = r.landingPageSections.list({ where: { pageId: i.pageId }, orderBy: 'position' })
        const position = i.position ?? existing.length + 1
        if (position > existing.length + 1) throw invalid('Position is past the end of the page.', { position, max: existing.length + 1 })
        for (const s of existing.filter((x) => x.position >= position).reverse()) r.landingPageSections.update(s.id, s.version, { position: s.position + 1 })
        r.landingPageSections.insert({ id: newId('sec'), pageId: i.pageId, position, kind: i.kind, content: i.content })
        return { pageId: i.pageId, sections: r.landingPageSections.list({ where: { pageId: i.pageId }, orderBy: 'position' }).map((s) => ({ id: s.id, position: s.position, kind: s.kind, content: s.content })) }
      })),
    act(6, 'Reorder page sections', 'Set the order of all sections. The list must contain every section once.', ['write'],
      z.object({ pageId: Id, sectionIds: z.array(Id).min(1).max(50) }),
      z.object({ pageId: z.string(), sections: z.array(SectionOut) }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.landingPages.get(i.pageId), 'Landing page', i.pageId)
        const existing = r.landingPageSections.list({ where: { pageId: i.pageId } })
        if (!isPermutation(i.sectionIds, existing.map((s) => s.id))) throw invalid('sectionIds must list every section of the page exactly once.', { expected: existing.map((s) => s.id).sort() })
        i.sectionIds.forEach((id, idx) => {
          const s = existing.find((x) => x.id === id)!
          if (s.position !== idx + 1) r.landingPageSections.update(id, s.version, { position: idx + 1 })
        })
        return { pageId: i.pageId, sections: r.landingPageSections.list({ where: { pageId: i.pageId }, orderBy: 'position' }).map((s) => ({ id: s.id, position: s.position, kind: s.kind, content: s.content })) }
      })),
    act(7, 'Attach form to page', 'Attach a form to a landing page, or detach it with a null formId.', ['write'],
      z.object({ pageId: Id, formId: Id.nullable(), expectedVersion: ExpectedVersion }),
      PageOut.extend({ form: z.object({ id: z.string(), name: z.string() }).nullable() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const form = i.formId ? need(r.forms.get(i.formId), 'Form', i.formId) : undefined
        const p = patchRow(r.landingPages, 'Landing page', i.pageId, i.expectedVersion, { formId: i.formId })
        return { ...toOut(p), form: form ? { id: form.id, name: form.name } : null }
      })),
    act(8, 'Set page SEO metadata', 'Set SEO title and description for a landing page. Null clears a value.', ['write'],
      z.object({ pageId: Id, seoTitle: SeoTitle.nullable().optional(), seoDescription: SeoDescription.nullable().optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.seoTitle !== undefined || v.seoDescription !== undefined, { message: 'give seoTitle or seoDescription', path: ['seoTitle'] }),
      PageOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const patch: { seoTitle?: string | null; seoDescription?: string | null } = {}
        if (i.seoTitle !== undefined) patch.seoTitle = i.seoTitle
        if (i.seoDescription !== undefined) patch.seoDescription = i.seoDescription
        return toOut(patchRow(r.landingPages, 'Landing page', i.pageId, i.expectedVersion, patch))
      })),
    act(9, 'Publish landing page', 'Simulated publish. Marks the page as published locally. Needs a headline and at least one section.', ['write', 'external'],
      z.object({ pageId: Id, expectedVersion: ExpectedVersion }),
      PageOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.landingPages.get(i.pageId), 'Landing page', i.pageId)
        if (p.status === 'published') throw conflict('already_published', 'The landing page is already published.')
        const missing: string[] = []
        if (!p.headline) missing.push('headline')
        if (r.landingPageSections.count({ pageId: p.id }) === 0) missing.push('sections')
        if (missing.length) throw conflict('not_publishable', `The page is not ready to publish. Missing: ${missing.join(', ')}.`, { missing })
        return toOut(patchRow(r.landingPages, 'Landing page', i.pageId, i.expectedVersion, { status: 'published', publishedAt: nowIso(ctx) }))
      })),
    act(10, 'Unpublish landing page', 'Simulated takedown of a published page. Reports published funnels that still use it.', ['destructive', 'external'],
      z.object({ pageId: Id, expectedVersion: ExpectedVersion }),
      PageOut.extend({ affectedFunnels: z.array(z.object({ funnelId: z.string(), name: z.string() })) }),
      (i, ctx) => withRepos(ctx, (r) => {
        const p = need(r.landingPages.get(i.pageId), 'Landing page', i.pageId)
        if (p.status !== 'published') throw conflict('not_published', 'The landing page is not published.')
        const affected = [...new Set(r.funnelSteps.list({ where: { landingPageId: p.id } }).map((s) => s.funnelId))]
          .map((id) => r.funnels.get(id))
          .filter((f) => f?.status === 'published')
          .map((f) => ({ funnelId: f!.id, name: f!.name }))
        return { ...toOut(patchRow(r.landingPages, 'Landing page', i.pageId, i.expectedVersion, { status: 'unpublished' })), affectedFunnels: affected }
      })),
  ],
})

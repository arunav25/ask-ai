import { z } from 'zod'
import type { SitePage, Website } from '../domain/types.js'
import { defineModule } from '../registry/index.js'
import { actFor, conflict, ExpectedVersion, Id, invalid, Limit, need, nowIso, Offset, paginate, parseJsonArray, patchRow, PublishStatus, SeoDescription, SeoTitle, withRepos, newId } from './_web/shared.js'

const Domain = z.string().trim().toLowerCase().max(253).regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'must be a hostname such as www.example.com')
const Path = z.string().trim().max(200).regex(/^\/[a-z0-9\-_/]*$/, 'must start with / and use lowercase letters, digits, - _ /')
const NavItem = z.object({ label: z.string().trim().min(1).max(40), path: Path })

const WebsiteOut = z.object({
  id: z.string(),
  name: z.string(),
  domain: z.string(),
  ownerId: z.string().nullable(),
  status: PublishStatus,
  homePageId: z.string().nullable(),
  navigation: z.array(NavItem),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  publishedAt: z.string().nullable(),
  version: z.number(),
})
const toOut = (w: Website): z.input<typeof WebsiteOut> => ({
  id: w.id,
  name: w.name,
  domain: w.domain,
  ownerId: w.ownerId,
  status: w.status,
  homePageId: w.homePageId,
  navigation: parseJsonArray<z.infer<typeof NavItem>>(w.navigation),
  seoTitle: w.seoTitle,
  seoDescription: w.seoDescription,
  publishedAt: w.publishedAt,
  version: w.version,
})
const PageOut = z.object({ id: z.string(), websiteId: z.string(), title: z.string(), path: z.string(), landingPageId: z.string().nullable() })
const pageOut = (p: Pick<SitePage, 'id' | 'websiteId' | 'title' | 'path' | 'landingPageId'>) => ({ id: p.id, websiteId: p.websiteId, title: p.title, path: p.path, landingPageId: p.landingPageId })

const M = 'M35'
const act = actFor(M)

export default defineModule({
  id: M,
  name: 'Websites',
  description: 'Manage sites and their page collections.',
  actions: [
    act(1, 'Create website', 'Create a draft website with a unique domain.', ['write'],
      z.object({ name: z.string().trim().min(1).max(100), domain: Domain, ownerId: Id.optional() }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        if (i.ownerId) need(r.users.get(i.ownerId), 'User', i.ownerId)
        if (r.websites.find({ domain: i.domain })) throw conflict('conflict', `Domain ${i.domain} is already used by another website.`)
        const w = r.websites.insert({ id: newId('site'), name: i.name, domain: i.domain, ownerId: i.ownerId ?? null, status: 'draft', homePageId: null, navigation: '[]', seoTitle: null, seoDescription: null, publishedAt: null })
        return toOut(w)
      })),
    act(2, 'Get website settings', 'Return one website with its pages, navigation, SEO defaults and home page.', ['read'],
      z.object({ websiteId: Id }),
      WebsiteOut.extend({ pages: z.array(PageOut.extend({ landingPageTitle: z.string().nullable(), landingPageStatus: PublishStatus.nullable() })), homePage: PageOut.nullable() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const w = need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        const pages = r.sitePages.list({ where: { websiteId: w.id }, orderBy: 'path' }).map((p) => {
          const lp = p.landingPageId ? r.landingPages.get(p.landingPageId) : undefined
          return { ...pageOut(p), landingPageTitle: lp?.title ?? null, landingPageStatus: lp?.status ?? null }
        })
        const home = pages.find((p) => p.id === w.homePageId)
        return { ...toOut(w), pages, homePage: home ? pageOut(home) : null }
      })),
    act(3, 'List websites', 'List websites, optionally filtered by status. An empty list is a valid result.', ['read'],
      z.object({ status: PublishStatus.optional(), limit: Limit, offset: Offset }),
      z.object({ websites: z.array(WebsiteOut.pick({ id: true, name: true, domain: true, status: true, homePageId: true }).extend({ pageCount: z.number() })), total: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const rows = r.websites.list({ where: i.status ? { status: i.status } : {}, orderBy: 'name' })
        const { items, total } = paginate(rows, i.limit, i.offset)
        return { total, websites: items.map((w) => ({ id: w.id, name: w.name, domain: w.domain, status: w.status, homePageId: w.homePageId, pageCount: r.sitePages.count({ websiteId: w.id }) })) }
      })),
    act(4, 'Rename website', 'Change the display name of a website.', ['write'],
      z.object({ websiteId: Id, name: z.string().trim().min(1).max(100), expectedVersion: ExpectedVersion }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, { name: i.name })))),
    act(5, 'Add website page', 'Add a page at a unique path, optionally backed by a landing page.', ['write'],
      z.object({ websiteId: Id, title: z.string().trim().min(1).max(100), path: Path, landingPageId: Id.optional() }),
      PageOut,
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        if (i.landingPageId) need(r.landingPages.get(i.landingPageId), 'Landing page', i.landingPageId)
        if (r.sitePages.find({ websiteId: i.websiteId, path: i.path })) throw conflict('conflict', `Path ${i.path} already exists on this website.`)
        return pageOut(r.sitePages.insert({ id: newId('sp'), websiteId: i.websiteId, title: i.title, path: i.path, landingPageId: i.landingPageId ?? null }))
      })),
    act(6, 'Set website home page', 'Choose which page of the website is the home page.', ['write'],
      z.object({ websiteId: Id, pageId: Id, expectedVersion: ExpectedVersion }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        const page = need(r.sitePages.get(i.pageId), 'Website page', i.pageId)
        if (page.websiteId !== i.websiteId) throw invalid('The page belongs to a different website.', { pageId: i.pageId })
        return toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, { homePageId: i.pageId }))
      })),
    act(7, 'Update site navigation', 'Replace the navigation menu. Every item must point to an existing page of the site.', ['write'],
      z.object({ websiteId: Id, items: z.array(NavItem).max(20), expectedVersion: ExpectedVersion }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        const paths = new Set(r.sitePages.list({ where: { websiteId: i.websiteId } }).map((p) => p.path))
        const unknown = i.items.filter((n) => !paths.has(n.path)).map((n) => n.path)
        if (unknown.length) throw invalid('Navigation points to pages that do not exist.', { unknownPaths: unknown })
        return toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, { navigation: JSON.stringify(i.items) }))
      })),
    act(8, 'Set site SEO defaults', 'Set the default SEO title and description. Null clears a value.', ['write'],
      z.object({ websiteId: Id, seoTitle: SeoTitle.nullable().optional(), seoDescription: SeoDescription.nullable().optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.seoTitle !== undefined || v.seoDescription !== undefined, { message: 'give seoTitle or seoDescription', path: ['seoTitle'] }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const patch: { seoTitle?: string | null; seoDescription?: string | null } = {}
        if (i.seoTitle !== undefined) patch.seoTitle = i.seoTitle
        if (i.seoDescription !== undefined) patch.seoDescription = i.seoDescription
        return toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, patch))
      })),
    act(9, 'Publish website', 'Simulated publish. Marks the website as published locally. Nothing is deployed. Needs a home page.', ['write', 'external'],
      z.object({ websiteId: Id, expectedVersion: ExpectedVersion }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const w = need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        if (w.status === 'published') throw conflict('already_published', 'The website is already published.')
        if (!w.homePageId) throw conflict('not_publishable', 'The website is not ready to publish. Missing: home page.', { missing: ['homePageId'] })
        return toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, { status: 'published', publishedAt: nowIso(ctx) }))
      })),
    act(10, 'Unpublish website', 'Simulated takedown. Marks a published website as unpublished locally.', ['destructive', 'external'],
      z.object({ websiteId: Id, expectedVersion: ExpectedVersion }),
      WebsiteOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const w = need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        if (w.status !== 'published') throw conflict('not_published', 'The website is not published.')
        return toOut(patchRow(r.websites, 'Website', i.websiteId, i.expectedVersion, { status: 'unpublished' }))
      })),
  ],
})

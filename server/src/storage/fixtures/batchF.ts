import { fakeChecksum } from '../../domain/batchF.js'
import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { SEED_CLOCK_ISO } from './index.js'

const WS = 'default'
const DAY = 86_400_000
const HOUR = 3_600_000
const rel = (days: number, hours = 0): string => new Date(Date.parse(SEED_CLOCK_ISO) + days * DAY + hours * HOUR).toISOString()

/**
 * Websites, funnels, landing pages, blog and media fixtures (M35-M39).
 * Own guard, so a database seeded before migration 016 gets these rows on the next seed.
 * Fixed IDs and instants relative to the seed clock. Links to users, contacts and forms.
 */
export function seedBatchF(db: Db): Record<string, number> {
  if (!db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'media_assets'")) return {}
  if (db.get('SELECT 1 AS x FROM media_assets LIMIT 1')) return {}
  // Needs the users, contacts and forms of the earlier fixtures.
  if (!db.get("SELECT 1 AS x FROM forms WHERE id = 'form-contact-us'") || !db.get("SELECT 1 AS x FROM users WHERE id = 'u-mgr-fay'")) return {}
  const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('unused'), WS)

  db.transaction(() => {
    // ---- Media assets ----
    const asset = (aid: string, folder: string, fileName: string, mimeType: string, sizeBytes: number, altText: string, user: string, days: number): void => {
      r.mediaAssets.insert({ id: aid, createdAt: rel(days), fileName, mimeType, sizeBytes, folder, altText, checksum: fakeChecksum(fileName, sizeBytes, 1), fileVersion: 1, uploadedByUserId: user })
    }
    asset('asset-logo', '/brand', 'logo.png', 'image/png', 18_432, 'Ask AI logo', 'u-mgr-fay', -120)
    asset('asset-hero', '/marketing', 'hero.jpg', 'image/jpeg', 245_760, '', 'u-mgr-fay', -60)
    asset('asset-cover', '/blog', 'cover-launch.jpg', 'image/jpeg', 180_224, 'Product launch cover', 'u-rep-ana', -30)
    asset('asset-guide', '/docs', 'onboarding-guide.pdf', 'application/pdf', 1_048_576, 'Onboarding guide', 'u-rep-ana', -45)
    asset('asset-unused', '/archive', 'old-banner.png', 'image/png', 52_224, 'Old banner', 'u-mgr-fay', -300)
    r.assetAccessLinks.insert({ id: 'link-guide-live', createdAt: rel(-1), assetId: 'asset-guide', token: 'tok-guide-live', expiresAt: rel(6), createdByUserId: 'u-rep-ana' })
    r.assetAccessLinks.insert({ id: 'link-guide-old', createdAt: rel(-20), assetId: 'asset-guide', token: 'tok-guide-old', expiresAt: rel(-13), createdByUserId: 'u-rep-ana' })

    // ---- Landing pages ----
    const seo = (title: string, description: string): string => JSON.stringify({ title, description })
    r.landingPages.insert({ id: 'lp-home', createdAt: rel(-90), name: 'Home', slug: 'home', title: 'Welcome to Ask AI', status: 'published', formId: 'form-contact-us', seoJson: seo('Ask AI', 'Conversational CRM'), publishedAt: rel(-80) })
    r.landingPages.insert({ id: 'lp-webinar', createdAt: rel(-40), name: 'Webinar signup', slug: 'webinar', title: 'Join our webinar', status: 'published', formId: 'form-contact-us', seoJson: '{}', publishedAt: rel(-35) })
    r.landingPages.insert({ id: 'lp-thanks', createdAt: rel(-40), name: 'Thank you', slug: 'thanks', title: 'Thanks for signing up', status: 'draft', formId: null, seoJson: '{}', publishedAt: null })
    r.landingPages.insert({ id: 'lp-promo', createdAt: rel(-25), name: 'Spring promo', slug: 'spring-promo', title: 'Spring promotion', status: 'unpublished', formId: 'form-draft-feedback', seoJson: '{}', publishedAt: rel(-20) })
    const sec = (sid: string, page: string, kind: 'hero' | 'text' | 'image' | 'cta' | 'form', heading: string, body: string, position: number, assetId: string | null = null): void => {
      r.pageSections.insert({ id: sid, createdAt: rel(-30), landingPageId: page, kind, heading, body, position, mediaAssetId: assetId })
    }
    sec('sec-home-1', 'lp-home', 'hero', 'Talk to your CRM', 'Ask questions in plain language.', 1, 'asset-hero')
    sec('sec-home-2', 'lp-home', 'text', 'Why Ask AI', 'Fast answers from your own data.', 2)
    sec('sec-home-3', 'lp-home', 'form', 'Contact us', '', 3)
    sec('sec-web-1', 'lp-webinar', 'hero', 'Live webinar', 'Reserve your seat.', 1)
    sec('sec-web-2', 'lp-webinar', 'cta', 'Sign up', 'Seats are limited.', 2, 'asset-logo')

    // ---- Websites ----
    r.websites.insert({ id: 'site-main', createdAt: rel(-100), name: 'Ask AI Marketing', domain: 'www.askai.example.test', status: 'published', homePageId: null, navigationJson: '[]', seoJson: JSON.stringify({ title: 'Ask AI', description: 'Conversational CRM' }), publishedAt: rel(-70) })
    r.websites.insert({ id: 'site-help', createdAt: rel(-20), name: 'Help Center', domain: null, status: 'draft', homePageId: null, navigationJson: '[]', seoJson: '{}', publishedAt: null })
    r.websitePages.insert({ id: 'wp-main-home', createdAt: rel(-100), websiteId: 'site-main', title: 'Home', slug: 'home', landingPageId: 'lp-home', position: 1 })
    r.websitePages.insert({ id: 'wp-main-webinar', createdAt: rel(-60), websiteId: 'site-main', title: 'Webinar', slug: 'webinar', landingPageId: 'lp-webinar', position: 2 })
    r.websitePages.insert({ id: 'wp-main-about', createdAt: rel(-60), websiteId: 'site-main', title: 'About', slug: 'about', landingPageId: null, position: 3 })
    r.websitePages.insert({ id: 'wp-help-start', createdAt: rel(-20), websiteId: 'site-help', title: 'Getting started', slug: 'getting-started', landingPageId: null, position: 1 })
    r.websites.update('site-main', 1, {
      homePageId: 'wp-main-home',
      navigationJson: JSON.stringify([{ label: 'Home', pageId: 'wp-main-home' }, { label: 'Webinar', pageId: 'wp-main-webinar' }, { label: 'Docs', url: 'https://docs.example.test' }]),
    })

    // ---- Funnels ----
    r.funnels.insert({ id: 'fun-webinar', createdAt: rel(-40), name: 'Webinar funnel', description: 'Landing, signup and confirmation.', status: 'published', goalStepId: null, goalLabel: null, publishedAt: rel(-35) })
    r.funnels.insert({ id: 'fun-draft', createdAt: rel(-10), name: 'Promo funnel', description: 'Not ready yet.', status: 'draft', goalStepId: null, goalLabel: null, publishedAt: null })
    r.funnelSteps.insert({ id: 'fs-web-1', createdAt: rel(-40), funnelId: 'fun-webinar', name: 'Landing', position: 1, landingPageId: 'lp-home' })
    r.funnelSteps.insert({ id: 'fs-web-2', createdAt: rel(-40), funnelId: 'fun-webinar', name: 'Signup', position: 2, landingPageId: 'lp-webinar' })
    r.funnelSteps.insert({ id: 'fs-web-3', createdAt: rel(-40), funnelId: 'fun-webinar', name: 'Confirmation', position: 3, landingPageId: 'lp-thanks' })
    r.funnelSteps.insert({ id: 'fs-draft-1', createdAt: rel(-10), funnelId: 'fun-draft', name: 'Offer', position: 1, landingPageId: null })
    r.funnels.update('fun-webinar', 1, { goalStepId: 'fs-web-3', goalLabel: 'Webinar registered' })
    // 6 landing visits (4 known contacts), 4 signups, 2 confirmations.
    const contacts = ['contact-sarah-chen', 'contact-sarah-okafor', 'contact-unique-omar', 'contact-cust-d14']
    let n = 0
    const ev = (step: string, contactId: string | null, hours: number): void => {
      r.funnelEvents.insert({ id: `fe-${String(++n).padStart(2, '0')}`, createdAt: rel(-5, hours), funnelId: 'fun-webinar', stepId: step, contactId, occurredAt: rel(-5, hours) })
    }
    contacts.forEach((c, i) => ev('fs-web-1', c, i))
    ev('fs-web-1', null, 5)
    ev('fs-web-1', null, 6)
    contacts.forEach((c, i) => ev('fs-web-2', c, 10 + i))
    ev('fs-web-3', contacts[0]!, 20)
    ev('fs-web-3', contacts[1]!, 21)

    // ---- Blog ----
    const post = (pid: string, title: string, slug: string, status: 'draft' | 'scheduled' | 'published' | 'unpublished', author: string, cats: string[], days: number, extra: { cover?: string; scheduledFor?: string; publishedAt?: string } = {}): void => {
      r.blogPosts.insert({
        id: pid, createdAt: rel(days), title, slug, excerpt: `${title} summary.`, body: `${title} body text.`, status, authorUserId: author,
        categoriesJson: JSON.stringify(cats), seoJson: '{}', coverAssetId: extra.cover ?? null, scheduledFor: extra.scheduledFor ?? null, publishedAt: extra.publishedAt ?? null,
      })
    }
    post('post-launch', 'We launched', 'we-launched', 'published', 'u-mgr-fay', ['news', 'product'], -30, { cover: 'asset-cover', publishedAt: rel(-28) })
    post('post-tips', 'Ten CRM tips', 'ten-crm-tips', 'draft', 'u-rep-ana', ['guides'], -7)
    post('post-future', 'Coming soon', 'coming-soon', 'scheduled', 'u-mgr-fay', ['news'], -3, { scheduledFor: rel(5) })
    post('post-old', 'Old news', 'old-news', 'unpublished', 'u-rep-ana', ['news'], -200, { publishedAt: rel(-190) })
  })

  const counts: Record<string, number> = {}
  for (const t of ['media_assets', 'asset_access_links', 'landing_pages', 'page_sections', 'websites', 'website_pages', 'funnels', 'funnel_steps', 'funnel_events', 'blog_posts']) {
    counts[t] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0
  }
  return counts
}

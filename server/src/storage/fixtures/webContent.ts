import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos, type Repos } from '../repos/index.js'
import { SEED_CLOCK_ISO } from './index.js'

const T0 = '2025-12-10T15:00:00.000Z'
const T1 = '2025-12-20T15:00:00.000Z'

/** Websites, funnels, landing pages, blog posts and media. Fixed IDs, fixed timestamps. Called inside the seed transaction. */
function insertWebContent(r: Repos): void {
  // form-contact-us comes from the M18 fixtures. These two extra forms exist only for landing pages.
  for (const [id, name, description] of [
    ['form-newsletter', 'Newsletter signup', 'Email capture'],
    ['form-demo', 'Book a demo', 'Demo request form'],
  ] as const) {
    r.forms.insert({ id, createdAt: T0, name, description, status: 'published', publishedAt: T1 })
  }

  for (const [slug, name] of [['news', 'News'], ['sales', 'Sales'], ['tips', 'Tips'], ['growth', 'Growth']] as const) {
    r.blogCategories.insert({ id: `cat-${slug}`, createdAt: T0, slug, name })
  }

  const asset = (id: string, name: string, folder: string, mimeType: string, sizeBytes: number, altText: string | null, uploadedBy: string) =>
    r.mediaAssets.insert({ id, createdAt: T0, name, folder, mimeType, sizeBytes, checksum: `sha256:${id}`, altText, uploadedBy, fileVersion: 1 })
  asset('asset-logo', 'logo.png', '/brand', 'image/png', 18_000, 'Acme logo', 'u-rep-ana')
  asset('asset-hero-spring', 'spring-hero.jpg', '/campaigns', 'image/jpeg', 240_000, 'Spring sale banner', 'u-rep-ana')
  asset('asset-brochure', 'brochure.pdf', '/downloads', 'application/pdf', 1_200_000, null, 'u-rep-ben')
  asset('asset-team-photo', 'team.jpg', '/team', 'image/jpeg', 310_000, null, 'u-rep-ben')

  r.landingPages.insert({ id: 'lp-home', createdAt: T0, title: 'Home', slug: 'home', headline: 'Welcome to Acme', body: 'We help teams grow.', status: 'published', formId: 'form-contact-us', heroAssetId: 'asset-logo', seoTitle: 'Acme home', seoDescription: 'Acme home page', publishedAt: T1 })
  r.landingPages.insert({ id: 'lp-spring-promo', createdAt: T0, title: 'Spring promo', slug: 'spring-promo', headline: 'Spring sale', body: 'Save 20 percent this spring.', status: 'published', formId: 'form-demo', heroAssetId: 'asset-hero-spring', seoTitle: 'Spring sale', seoDescription: 'Save 20 percent', publishedAt: T1 })
  r.landingPages.insert({ id: 'lp-thanks', createdAt: T0, title: 'Thank you', slug: 'thank-you', headline: 'Thanks!', body: 'We will be in touch.', status: 'published', formId: null, heroAssetId: null, seoTitle: null, seoDescription: null, publishedAt: T1 })
  r.landingPages.insert({ id: 'lp-webinar', createdAt: T0, title: 'Webinar signup', slug: 'webinar', headline: 'Join our webinar', body: null, status: 'draft', formId: null, heroAssetId: null, seoTitle: null, seoDescription: null, publishedAt: null })
  r.landingPages.insert({ id: 'lp-old-offer', createdAt: T0, title: 'Old offer', slug: 'old-offer', headline: 'Expired offer', body: 'No longer available.', status: 'unpublished', formId: null, heroAssetId: null, seoTitle: null, seoDescription: null, publishedAt: T0 })
  ;(
    [
      ['sec-spring-1', 'lp-spring-promo', 1, 'hero', 'Big spring savings'],
      ['sec-spring-2', 'lp-spring-promo', 2, 'features', 'Fast, simple, friendly'],
      ['sec-spring-3', 'lp-spring-promo', 3, 'cta', 'Book a demo today'],
      ['sec-home-1', 'lp-home', 1, 'hero', 'Welcome'],
    ] as const
  ).forEach(([id, pageId, position, kind, content]) => r.landingPageSections.insert({ id, createdAt: T0, pageId, position, kind, content }))

  r.websites.insert({ id: 'site-main', createdAt: T0, name: 'Acme Main Site', domain: 'www.acme.example.com', ownerId: 'u-rep-ana', status: 'published', homePageId: null, navigation: JSON.stringify([{ label: 'Home', path: '/' }, { label: 'Pricing', path: '/pricing' }]), seoTitle: 'Acme', seoDescription: 'Acme corporate site', publishedAt: T1 })
  r.websites.insert({ id: 'site-micro', createdAt: T0, name: 'Spring Microsite', domain: 'spring.acme.example.com', ownerId: 'u-rep-ben', status: 'draft', homePageId: null, navigation: '[]', seoTitle: null, seoDescription: null, publishedAt: null })
  r.sitePages.insert({ id: 'sp-main-home', createdAt: T0, websiteId: 'site-main', title: 'Home', path: '/', landingPageId: 'lp-home' })
  r.sitePages.insert({ id: 'sp-main-pricing', createdAt: T0, websiteId: 'site-main', title: 'Pricing', path: '/pricing', landingPageId: null })
  r.sitePages.insert({ id: 'sp-micro-landing', createdAt: T0, websiteId: 'site-micro', title: 'Spring', path: '/', landingPageId: 'lp-spring-promo' })
  r.websites.update('site-main', 1, { homePageId: 'sp-main-home' })

  r.funnels.insert({ id: 'fn-spring', createdAt: T0, name: 'Spring promo funnel', description: 'Promo to thank-you', websiteId: 'site-micro', status: 'published', goalKind: 'form_submitted', goalStepId: null, goalValueCents: 25_000, publishedAt: T1 })
  r.funnels.insert({ id: 'fn-webinar', createdAt: T0, name: 'Webinar funnel', description: 'Draft funnel with an unpublished page', websiteId: null, status: 'draft', goalKind: null, goalStepId: null, goalValueCents: null, publishedAt: null })
  r.funnels.insert({ id: 'fn-empty', createdAt: T0, name: 'Empty funnel', description: null, websiteId: null, status: 'draft', goalKind: null, goalStepId: null, goalValueCents: null, publishedAt: null })
  r.funnelSteps.insert({ id: 'step-spring-1', createdAt: T0, funnelId: 'fn-spring', position: 1, name: 'Promo page', landingPageId: 'lp-spring-promo' })
  r.funnelSteps.insert({ id: 'step-spring-2', createdAt: T0, funnelId: 'fn-spring', position: 2, name: 'Thank you', landingPageId: 'lp-thanks' })
  r.funnelSteps.insert({ id: 'step-webinar-1', createdAt: T0, funnelId: 'fn-webinar', position: 1, name: 'Signup', landingPageId: 'lp-webinar' })
  r.funnelSteps.insert({ id: 'step-webinar-2', createdAt: T0, funnelId: 'fn-webinar', position: 2, name: 'Confirmation', landingPageId: null })
  r.funnels.update('fn-spring', 1, { goalStepId: 'step-spring-2' })
  const visitors = ['contact-j3-unbooked-1', 'contact-j3-unbooked-2', 'contact-j3-unbooked-3', 'contact-j3-booked-1', 'contact-j3-booked-2', 'contact-sarah-chen']
  visitors.forEach((contactId, i) => r.funnelEvents.insert({ id: `ev-spring-v1-${i + 1}`, createdAt: T1, funnelId: 'fn-spring', stepId: 'step-spring-1', contactId, kind: 'visit', occurredAt: T1 }))
  visitors.slice(0, 3).forEach((contactId, i) => r.funnelEvents.insert({ id: `ev-spring-v2-${i + 1}`, createdAt: T1, funnelId: 'fn-spring', stepId: 'step-spring-2', contactId, kind: 'visit', occurredAt: T1 }))
  visitors.slice(0, 2).forEach((contactId, i) => r.funnelEvents.insert({ id: `ev-spring-c2-${i + 1}`, createdAt: T1, funnelId: 'fn-spring', stepId: 'step-spring-2', contactId, kind: 'conversion', occurredAt: T1 }))

  const post = (id: string, title: string, slug: string, authorId: string | null, status: 'draft' | 'scheduled' | 'published' | 'unpublished', categories: string[], extra: { cover?: string; scheduledAt?: string; publishedAt?: string } = {}) =>
    r.blogPosts.insert({ id, createdAt: T0, title, slug, body: `${title}: body text.`, excerpt: null, authorId, status, categories: JSON.stringify(categories), coverAssetId: extra.cover ?? null, seoTitle: null, seoDescription: null, scheduledAt: extra.scheduledAt ?? null, publishedAt: extra.publishedAt ?? null })
  post('post-welcome', 'Welcome to our blog', 'welcome', 'u-rep-ana', 'published', ['news'], { cover: 'asset-hero-spring', publishedAt: T1 })
  post('post-tips', 'Five sales tips', 'five-sales-tips', 'u-rep-ben', 'draft', ['sales', 'tips'])
  post('post-launch', 'Product launch', 'product-launch', 'u-rep-ana', 'scheduled', ['news'], { scheduledAt: '2026-02-01T14:00:00.000Z' })
  post('post-retired', 'Retired announcement', 'retired', 'u-rep-ben', 'unpublished', ['news'], { publishedAt: T0 })
  post('post-orphan', 'Unassigned draft', 'unassigned-draft', null, 'draft', [])
}

/** Runs after seedAutomation (it needs the M18 forms). Guarded, so it is idempotent. */
export function seedWebContent(db: Db): Record<string, number> {
  if (!db.get('SELECT 1 AS x FROM blog_categories LIMIT 1') && db.get('SELECT 1 AS x FROM forms WHERE id = ?', 'form-contact-us')) {
    const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('unused'), 'default')
    db.transaction(() => insertWebContent(r))
  }
  return {}
}

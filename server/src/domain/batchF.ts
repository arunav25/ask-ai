import type { BaseRow } from './types.js'

// ---- Enums ----
export const SITE_STATUSES = ['draft', 'published', 'unpublished'] as const
export const PAGE_STATUSES = ['draft', 'published', 'unpublished'] as const
export const FUNNEL_STATUSES = ['draft', 'published'] as const
export const POST_STATUSES = ['draft', 'scheduled', 'published', 'unpublished'] as const
export const SECTION_KINDS = ['hero', 'text', 'image', 'cta', 'form'] as const

export type SiteStatus = (typeof SITE_STATUSES)[number]
export type PageStatus = (typeof PAGE_STATUSES)[number]
export type FunnelStatus = (typeof FUNNEL_STATUSES)[number]
export type PostStatus = (typeof POST_STATUSES)[number]
export type SectionKind = (typeof SECTION_KINDS)[number]

// ---- Rows ----
export interface Website extends BaseRow {
  name: string; domain: string | null; status: SiteStatus; homePageId: string | null
  navigationJson: string; seoJson: string; publishedAt: string | null
}
export interface WebsitePage extends BaseRow { websiteId: string; title: string; slug: string; landingPageId: string | null; position: number }
export interface Funnel extends BaseRow { name: string; description: string; status: FunnelStatus; goalStepId: string | null; goalLabel: string | null; publishedAt: string | null }
export interface FunnelStep extends BaseRow { funnelId: string; name: string; position: number; landingPageId: string | null }
export interface FunnelEvent extends BaseRow { funnelId: string; stepId: string; contactId: string | null; occurredAt: string }
export interface LandingPage extends BaseRow {
  name: string; slug: string; title: string; status: PageStatus; formId: string | null
  seoJson: string; publishedAt: string | null
}
export interface PageSection extends BaseRow { landingPageId: string; kind: SectionKind; heading: string; body: string; position: number; mediaAssetId: string | null }
export interface BlogPost extends BaseRow {
  title: string; slug: string; excerpt: string; body: string; status: PostStatus; authorUserId: string
  categoriesJson: string; seoJson: string; coverAssetId: string | null; scheduledFor: string | null; publishedAt: string | null
}
export interface MediaAsset extends BaseRow {
  fileName: string; mimeType: string; sizeBytes: number; folder: string; altText: string
  checksum: string; fileVersion: number; uploadedByUserId: string
}
export interface AssetAccessLink extends BaseRow { assetId: string; token: string; expiresAt: string; createdByUserId: string | null }

// ---- Pure rules ----
export interface Seo { title?: string; description?: string; canonicalUrl?: string; noIndex?: boolean }
export interface NavItem { label: string; pageId?: string; url?: string }

export const parseJson = <T>(s: string, fallback: T): T => {
  try { return JSON.parse(s) as T } catch { return fallback }
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const slugify = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)

/** Deterministic stand-in for a content hash: no real file is stored. */
export function fakeChecksum(fileName: string, sizeBytes: number, version: number): string {
  let h = 2166136261
  for (const c of `${fileName}|${sizeBytes}|${version}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0
  return h.toString(16).padStart(8, '0')
}

export interface StepStat { stepId: string; name: string; position: number; visits: number; uniqueContacts: number }
export interface FunnelMetrics {
  steps: Array<StepStat & { dropOffFromPrevious: number | null }>
  entered: number
  converted: number
  conversionRate: number | null
}
/** Rates are fractions rounded to 4 places. null when nobody entered or no goal is set. */
export function funnelMetrics(steps: readonly StepStat[], goalStepId: string | null): FunnelMetrics {
  const sorted = [...steps].sort((a, b) => a.position - b.position)
  const out = sorted.map((s, i) => {
    const prev = sorted[i - 1]
    const dropOffFromPrevious = prev && prev.visits > 0 ? Math.round(((prev.visits - s.visits) / prev.visits) * 10000) / 10000 : null
    return { ...s, dropOffFromPrevious }
  })
  const entered = sorted[0]?.visits ?? 0
  const goal = goalStepId ? sorted.find((s) => s.stepId === goalStepId) : undefined
  const converted = goal?.visits ?? 0
  return { steps: out, entered, converted, conversionRate: goal && entered > 0 ? Math.round((converted / entered) * 10000) / 10000 : null }
}

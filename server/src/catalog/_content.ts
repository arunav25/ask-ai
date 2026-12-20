/** Shared helpers for the website and content modules (M35-M39). The underscore keeps the loader from treating this as a module. */
import { z } from 'zod'
import { type Seo, SLUG_RE, parseJson, slugify } from '../domain/batchF.js'
import { invalid } from './_kit.js'

export const slug = z.string().min(1).max(80).regex(SLUG_RE, 'Use lowercase letters, digits and single dashes')
export const name = z.string().trim().min(1).max(120)
export const seoIn = {
  title: z.string().trim().min(1).max(70).optional(),
  description: z.string().trim().min(1).max(160).optional(),
  canonicalUrl: z.url().max(300).optional(),
  noIndex: z.boolean().optional(),
}
export const seoOut = z.object({ title: z.string().optional(), description: z.string().optional(), canonicalUrl: z.string().optional(), noIndex: z.boolean().optional() })
export const hasSeo = (v: Seo): boolean => Object.values(v).some((x) => x !== undefined)
export const readSeo = (json: string): Seo => parseJson<Seo>(json, {})
/** Merges the given keys over the stored SEO and returns the JSON to store. */
export function mergeSeo(json: string, given: Seo): string {
  const next: Record<string, unknown> = { ...readSeo(json) }
  for (const [k, v] of Object.entries(given)) if (v !== undefined) next[k] = v
  return JSON.stringify(next)
}
/** Slug from the caller or derived from a title. Throws when nothing usable remains. */
export function slugOr(given: string | undefined, from: string): string {
  const s = given ?? slugify(from)
  if (!SLUG_RE.test(s)) throw invalid('slug_unusable', 'Give a slug of lowercase letters, digits and dashes.', { field: 'slug' })
  return s
}
export const dedupe = <T>(xs: readonly T[]): T[] => [...new Set(xs)]

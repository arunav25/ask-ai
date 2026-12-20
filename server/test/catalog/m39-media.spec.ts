import { beforeEach, describe, expect, it } from 'vitest'
import { guardInvalidCoverage, plainHarness, type PlainHarness } from './harness.js'

let h: PlainHarness
beforeEach(() => {
  h = plainHarness()
})

describe('M39 media assets', () => {
  it('M39.A01 records an uploaded asset from content (simulated)', async () => {
    const out = await h.ok('M39.A01', { name: 'new.png', folder: '/brand', mimeType: 'image/png', uploadedBy: 'u-rep-ana', content: 'pixels', altText: 'A picture' })
    expect(out).toMatchObject({ sizeBytes: 6, fileVersion: 1 })
    expect(out.checksum).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(h.row('SELECT name, folder, alt_text FROM media_assets WHERE id = ?', out.id)).toEqual({ name: 'new.png', folder: '/brand', alt_text: 'A picture' })
  })
  it('M39.A01 rejects bad types, sizes, folders, duplicates, unknown users and alt text on files', async () => {
    const base = { name: 'n.png', mimeType: 'image/png', uploadedBy: 'u-rep-ana', sizeBytes: 10 }
    expect((await h.fail('M39.A01', { ...base, mimeType: 'application/x-msdownload' })).issues?.[0]?.path).toBe('mimeType')
    expect((await h.fail('M39.A01', { ...base, sizeBytes: 99_999_999 })).issues?.[0]?.path).toBe('sizeBytes')
    expect((await h.fail('M39.A01', { ...base, folder: '../etc' })).issues?.[0]?.path).toBe('folder')
    expect((await h.fail('M39.A01', { ...base, name: 'a/b.png' })).issues?.[0]?.path).toBe('name')
    expect((await h.fail('M39.A01', { name: 'n.png', mimeType: 'image/png', uploadedBy: 'u-rep-ana' })).reason).toBe('invalid_input')
    expect((await h.fail('M39.A01', { ...base, name: 'logo.png', folder: '/brand' })).reason).toBe('conflict')
    expect((await h.fail('M39.A01', { ...base, uploadedBy: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M39.A01', { ...base, mimeType: 'application/pdf', altText: 'x' })).reason).toBe('invalid_input')
  })

  it('M39.A02 returns metadata with uploader and reference count', async () => {
    const out = await h.ok('M39.A02', { assetId: 'asset-hero-spring' })
    expect(out).toMatchObject({ name: 'spring-hero.jpg', uploaderName: 'Ana Reyes', referenceCount: 2 })
    expect((await h.ok('M39.A02', { assetId: 'asset-brochure' })).referenceCount).toBe(0)
  })
  it('M39.A02 reports not found', async () => {
    expect((await h.fail('M39.A02', { assetId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M39.A02', {})).issues?.[0]?.path).toBe('assetId')
  })

  it('M39.A03 searches by name, folder and type', async () => {
    expect((await h.ok('M39.A03', { query: 'SPRING' })).assets.map((a: { id: string }) => a.id)).toEqual(['asset-hero-spring'])
    expect((await h.ok('M39.A03', { folder: '/team' })).total).toBe(1)
    expect((await h.ok('M39.A03', { mimeTypePrefix: 'image/' })).total).toBe(3)
    expect(await h.ok('M39.A03', { query: 'zzz' })).toEqual({ assets: [], total: 0 })
  })
  it('M39.A03 rejects a bad folder', async () => {
    expect((await h.fail('M39.A03', { folder: 'brand' })).issues?.[0]?.path).toBe('folder')
  })

  it('M39.A04 renames an asset', async () => {
    await h.ok('M39.A04', { assetId: 'asset-brochure', name: 'catalog.pdf' })
    expect(h.row('SELECT name, version FROM media_assets WHERE id = ?', 'asset-brochure')).toEqual({ name: 'catalog.pdf', version: 2 })
  })
  it('M39.A04 rejects clashes, stale versions and bad names', async () => {
    await h.ok('M39.A06', { assetId: 'asset-team-photo', folder: '/downloads' })
    await h.ok('M39.A04', { assetId: 'asset-team-photo', name: 'brochure.pdf2' })
    expect((await h.fail('M39.A04', { assetId: 'asset-team-photo', name: 'brochure.pdf' })).reason).toBe('conflict')
    expect((await h.fail('M39.A04', { assetId: 'asset-brochure', name: 'x.pdf', expectedVersion: 5 })).reason).toBe('version_conflict')
    expect((await h.fail('M39.A04', { assetId: 'asset-brochure', name: '' })).issues?.[0]?.path).toBe('name')
  })

  it('M39.A05 sets and clears alt text on an image', async () => {
    await h.ok('M39.A05', { assetId: 'asset-team-photo', altText: 'The team' })
    expect(h.row('SELECT alt_text FROM media_assets WHERE id = ?', 'asset-team-photo')?.alt_text).toBe('The team')
    await h.ok('M39.A05', { assetId: 'asset-team-photo', altText: '' })
    expect(h.row('SELECT alt_text FROM media_assets WHERE id = ?', 'asset-team-photo')?.alt_text).toBeNull()
  })
  it('M39.A05 rejects non-images, long text and unknown assets', async () => {
    expect((await h.fail('M39.A05', { assetId: 'asset-brochure', altText: 'x' })).reason).toBe('invalid_input')
    expect((await h.fail('M39.A05', { assetId: 'asset-team-photo', altText: 'x'.repeat(301) })).issues?.[0]?.path).toBe('altText')
    expect((await h.fail('M39.A05', { assetId: 'nope', altText: 'x' })).reason).toBe('not_found')
  })

  it('M39.A06 moves an asset to another folder', async () => {
    await h.ok('M39.A06', { assetId: 'asset-team-photo', folder: '/archive/2025' })
    expect(h.row('SELECT folder FROM media_assets WHERE id = ?', 'asset-team-photo')?.folder).toBe('/archive/2025')
  })
  it('M39.A06 rejects bad folders, name clashes and unknown assets', async () => {
    expect((await h.fail('M39.A06', { assetId: 'asset-team-photo', folder: 'archive' })).issues?.[0]?.path).toBe('folder')
    await h.ok('M39.A01', { name: 'team.jpg', folder: '/archive', mimeType: 'image/jpeg', uploadedBy: 'u-rep-ana', sizeBytes: 5 })
    expect((await h.fail('M39.A06', { assetId: 'asset-team-photo', folder: '/archive' })).reason).toBe('conflict')
    expect((await h.fail('M39.A06', { assetId: 'nope', folder: '/x' })).reason).toBe('not_found')
  })

  it('M39.A07 replaces the file and keeps references', async () => {
    const out = await h.ok('M39.A07', { assetId: 'asset-hero-spring', mimeType: 'image/jpeg', content: 'new pixels' })
    expect(out).toMatchObject({ fileVersion: 2, sizeBytes: 10 })
    expect(h.row('SELECT file_version, checksum FROM media_assets WHERE id = ?', 'asset-hero-spring')?.checksum).toBe(out.checksum)
    expect((await h.ok('M39.A08', { assetId: 'asset-hero-spring' })).references).toHaveLength(2)
  })
  it('M39.A07 rejects a media type change, missing content, stale version and unknown assets', async () => {
    expect((await h.fail('M39.A07', { assetId: 'asset-hero-spring', mimeType: 'image/png', sizeBytes: 5 })).reason).toBe('invalid_input')
    expect((await h.fail('M39.A07', { assetId: 'asset-hero-spring', mimeType: 'image/jpeg' })).reason).toBe('invalid_input')
    expect((await h.fail('M39.A07', { assetId: 'asset-hero-spring', mimeType: 'image/jpeg', sizeBytes: 5, expectedVersion: 3 })).reason).toBe('version_conflict')
    expect((await h.fail('M39.A07', { assetId: 'nope', mimeType: 'image/jpeg', sizeBytes: 5 })).reason).toBe('not_found')
    expect((await h.fail('M39.A07', { assetId: '', mimeType: 'image/jpeg', sizeBytes: 5 })).issues?.[0]?.path).toBe('assetId')
  })

  it('M39.A08 lists landing pages and posts that use an asset', async () => {
    const out = await h.ok('M39.A08', { assetId: 'asset-hero-spring' })
    expect(out.references).toEqual([
      { kind: 'landing_page', id: 'lp-spring-promo', title: 'Spring promo', role: 'hero' },
      { kind: 'blog_post', id: 'post-welcome', title: 'Welcome to our blog', role: 'cover' },
    ])
    expect((await h.ok('M39.A08', { assetId: 'asset-brochure' })).references).toEqual([])
  })
  it('M39.A08 reports not found', async () => {
    expect((await h.fail('M39.A08', { assetId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M39.A08', {})).issues?.[0]?.path).toBe('assetId')
  })

  it('M39.A09 records an expiring access link (simulated)', async () => {
    const out = await h.ok('M39.A09', { assetId: 'asset-brochure', ttlMinutes: 30, createdBy: 'u-rep-ben' })
    expect(out.expiresAt).toBe('2026-01-05T09:30:00.000Z')
    expect(out.url).toMatch(/^https:\/\/assets\.example\.invalid\/dl\//)
    expect(h.row('SELECT asset_id, expires_at FROM asset_access_links WHERE id = ?', out.linkId)).toEqual({ asset_id: 'asset-brochure', expires_at: out.expiresAt })
  })
  it('M39.A09 rejects bad lifetimes and unknown ids', async () => {
    expect((await h.fail('M39.A09', { assetId: 'asset-brochure', ttlMinutes: 0 })).issues?.[0]?.path).toBe('ttlMinutes')
    expect((await h.fail('M39.A09', { assetId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M39.A09', { assetId: 'asset-brochure', createdBy: 'nope' })).reason).toBe('not_found')
  })

  it('M39.A10 deletes an unreferenced asset with its links', async () => {
    await h.ok('M39.A09', { assetId: 'asset-brochure' })
    const out = await h.ok('M39.A10', { assetId: 'asset-brochure' })
    expect(out).toEqual({ deletedAssetId: 'asset-brochure', removedLinks: 1 })
    expect(h.row('SELECT 1 AS x FROM media_assets WHERE id = ?', 'asset-brochure')).toBeUndefined()
  })
  it('M39.A10 refuses referenced assets and handles stale versions and unknown ids', async () => {
    const e = await h.fail('M39.A10', { assetId: 'asset-hero-spring' })
    expect(e.reason).toBe('asset_in_use')
    expect(e.message).toContain('Spring promo')
    expect(h.row('SELECT 1 AS x FROM media_assets WHERE id = ?', 'asset-hero-spring')).toBeTruthy()
    expect((await h.fail('M39.A10', { assetId: 'asset-brochure', expectedVersion: 4 })).reason).toBe('version_conflict')
    expect((await h.fail('M39.A10', { assetId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M39.A10', {})).issues?.[0]?.path).toBe('assetId')
  })
  guardInvalidCoverage('M39')
})

import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M39 media assets', () => {
  it('M39.A01 smoke registers an asset with a checksum', async () => {
    const a = await h.ok('M39.A01', { fileName: 'team.png', mimeType: 'IMAGE/PNG', sizeBytes: 2048, folder: '/brand', uploadedByUserId: 'u-mgr-fay' })
    expect(a).toMatchObject({ mimeType: 'image/png', folder: '/brand', fileVersion: 1, altText: '' })
    expect(a.checksum).toMatch(/^[0-9a-f]{8}$/)
    expect(h.repos().mediaAssets.get(a.id)?.fileName).toBe('team.png')
  })
  it('M39.A01 invalid input, duplicate name, inactive or unknown uploader', async () => {
    const ok = { fileName: 'a.png', mimeType: 'image/png', sizeBytes: 1, uploadedByUserId: 'u-mgr-fay' }
    await h.invalid('M39.A01', { ...ok, fileName: 'a/b.png' }, 'fileName')
    await h.invalid('M39.A01', { ...ok, mimeType: 'png' }, 'mimeType')
    await h.invalid('M39.A01', { ...ok, sizeBytes: -1 }, 'sizeBytes')
    await h.invalid('M39.A01', { ...ok, folder: 'brand' }, 'folder')
    await h.reason('M39.A01', { ...ok, fileName: 'logo.png', folder: '/brand' }, 'invalid_state')
    await h.reason('M39.A01', { ...ok, uploadedByUserId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M39.A01', { ...ok, uploadedByUserId: 'nope' }, 'not_found')
  })

  it('M39.A02 smoke returns metadata, uploader, reference count and live links', async () => {
    const a = await h.ok('M39.A02', { assetId: 'asset-guide' })
    expect(a).toMatchObject({ fileName: 'onboarding-guide.pdf', uploaderName: 'Ana Reyes', referenceCount: 0, activeAccessLinks: 1 })
    expect((await h.ok('M39.A02', { assetId: 'asset-hero' })).referenceCount).toBe(1)
  })
  it('M39.A02 invalid input and unknown id', async () => {
    await h.invalid('M39.A02', {}, 'assetId')
    await h.reason('M39.A02', { assetId: 'nope' }, 'not_found')
  })

  it('M39.A03 smoke searches by text, folder and MIME family', async () => {
    expect((await h.ok('M39.A03', { query: 'hero' })).items.map((i: { id: string }) => i.id)).toEqual(['asset-hero'])
    expect((await h.ok('M39.A03', { folder: '/docs' })).total).toBe(1)
    expect((await h.ok('M39.A03', { mimeType: 'image' })).total).toBe(4)
    expect((await h.ok('M39.A03', { mimeType: 'application/pdf' })).total).toBe(1)
    expect(await h.ok('M39.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M39.A03', { query: '%' })).total).toBe(0)
  })
  it('M39.A03 invalid paging, folder and MIME filter', async () => {
    await h.invalid('M39.A03', { limit: 0 }, 'limit')
    await h.invalid('M39.A03', { folder: 'docs' }, 'folder')
    await h.invalid('M39.A03', { mimeType: 'a/b/c' }, 'mimeType')
  })

  it('M39.A04 smoke renames an asset', async () => {
    const a = await h.ok('M39.A04', { assetId: 'asset-unused', fileName: 'banner-2024.png', expectedVersion: 1 })
    expect(a).toMatchObject({ fileName: 'banner-2024.png', version: 2 })
    expect(h.repos().mediaAssets.get('asset-unused')?.fileName).toBe('banner-2024.png')
  })
  it('M39.A04 invalid: bad name, duplicate in folder, stale version, unknown id', async () => {
    await h.invalid('M39.A04', { assetId: 'asset-unused', fileName: 'a/b' }, 'fileName')
    await h.ok('M39.A01', { fileName: 'dup.png', mimeType: 'image/png', sizeBytes: 1, folder: '/archive', uploadedByUserId: 'u-mgr-fay' })
    await h.reason('M39.A04', { assetId: 'asset-unused', fileName: 'dup.png' }, 'invalid_state')
    await h.reason('M39.A04', { assetId: 'asset-unused', fileName: 'x.png', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M39.A04', { assetId: 'nope', fileName: 'x.png' }, 'not_found')
  })

  it('M39.A05 smoke sets and clears alt text', async () => {
    expect((await h.ok('M39.A05', { assetId: 'asset-hero', altText: 'Smiling team' })).altText).toBe('Smiling team')
    expect(h.repos().mediaAssets.get('asset-hero')?.altText).toBe('Smiling team')
    expect((await h.ok('M39.A05', { assetId: 'asset-hero', altText: '' })).altText).toBe('')
  })
  it('M39.A05 invalid: missing, too long, stale version', async () => {
    await h.invalid('M39.A05', { assetId: 'asset-hero' }, 'altText')
    await h.invalid('M39.A05', { assetId: 'asset-hero', altText: 'x'.repeat(301) }, 'altText')
    await h.reason('M39.A05', { assetId: 'asset-hero', altText: 'x', expectedVersion: 2 }, 'version_conflict')
  })

  it('M39.A06 smoke moves an asset and keeps its references', async () => {
    const a = await h.ok('M39.A06', { assetId: 'asset-hero', folder: '/marketing/2026' })
    expect(a.folder).toBe('/marketing/2026')
    expect(h.repos().mediaAssets.get('asset-hero')?.folder).toBe('/marketing/2026')
    expect((await h.ok('M39.A08', { assetId: 'asset-hero' })).total).toBe(1)
  })
  it('M39.A06 invalid folder, name clash, unknown id', async () => {
    await h.invalid('M39.A06', { assetId: 'asset-hero', folder: 'x' }, 'folder')
    await h.invalid('M39.A06', { assetId: 'asset-hero', folder: '/a//b' }, 'folder')
    await h.ok('M39.A01', { fileName: 'hero.jpg', mimeType: 'image/jpeg', sizeBytes: 1, folder: '/brand', uploadedByUserId: 'u-mgr-fay' })
    await h.reason('M39.A06', { assetId: 'asset-hero', folder: '/brand' }, 'invalid_state')
    await h.reason('M39.A06', { assetId: 'nope', folder: '/brand' }, 'not_found')
  })

  it('M39.A07 smoke replaces the file, bumps the file version and changes the checksum', async () => {
    const before = h.repos().mediaAssets.get('asset-hero')!
    const a = await h.ok('M39.A07', { assetId: 'asset-hero', sizeBytes: 300_000, mimeType: 'image/webp' })
    expect(a).toMatchObject({ fileVersion: 2, sizeBytes: 300_000, mimeType: 'image/webp', fileName: 'hero.jpg' })
    expect(a.checksum).not.toBe(before.checksum)
    expect(h.repos().mediaAssets.get('asset-hero')?.fileVersion).toBe(2)
  })
  it('M39.A07 invalid: size, family change, stale version, unknown id', async () => {
    await h.invalid('M39.A07', { assetId: 'asset-hero', sizeBytes: 104_857_601 }, 'sizeBytes')
    await h.invalid('M39.A07', { assetId: 'asset-hero' }, 'sizeBytes')
    await h.reason('M39.A07', { assetId: 'asset-hero', sizeBytes: 1, mimeType: 'application/pdf' }, 'invalid_state')
    await h.reason('M39.A07', { assetId: 'asset-hero', sizeBytes: 1, expectedVersion: 4 }, 'version_conflict')
    await h.reason('M39.A07', { assetId: 'nope', sizeBytes: 1 }, 'not_found')
  })

  it('M39.A08 smoke lists references across pages, posts and lessons', async () => {
    await h.ok('M41.A05', { lessonId: 'les-onb-1', mediaAssetId: 'asset-cover' })
    const r = await h.ok('M39.A08', { assetId: 'asset-cover' })
    expect(r.total).toBe(2)
    expect(r.items).toEqual([
      { kind: 'blog_cover', id: 'post-launch', ownerId: 'post-launch', label: 'We launched' },
      { kind: 'lesson', id: 'les-onb-1', ownerId: 'course-onboarding', label: expect.any(String) },
    ])
    expect((await h.ok('M39.A08', { assetId: 'asset-logo' })).items).toMatchObject([{ kind: 'landing_page_section', id: 'sec-web-2', label: 'Webinar signup' }])
  })
  it('M39.A08 empty result, invalid input and unknown id', async () => {
    expect(await h.ok('M39.A08', { assetId: 'asset-unused' })).toEqual({ assetId: 'asset-unused', total: 0, items: [] })
    await h.invalid('M39.A08', {}, 'assetId')
    await h.reason('M39.A08', { assetId: 'nope' }, 'not_found')
  })

  it('M39.A09 smoke records a simulated link that expires after the given hours', async () => {
    const l = await h.ok('M39.A09', { assetId: 'asset-guide', ttlHours: 2, createdByUserId: 'u-mgr-fay' })
    expect(l.expiresAt).toBe('2026-01-05T11:00:00.000Z')
    expect(l.url).toMatch(/^https:\/\/assets\.example\.test\/a\/tok_[0-9a-f]{32}$/)
    expect(h.repos().assetAccessLinks.get(l.linkId)).toMatchObject({ assetId: 'asset-guide', createdByUserId: 'u-mgr-fay' })
    expect((await h.ok('M39.A02', { assetId: 'asset-guide' })).activeAccessLinks).toBe(2)
  })
  it('M39.A09 invalid ttl, unknown asset and unknown creator', async () => {
    await h.invalid('M39.A09', { assetId: 'asset-guide', ttlHours: 0 }, 'ttlHours')
    await h.invalid('M39.A09', { assetId: 'asset-guide', ttlHours: 721 }, 'ttlHours')
    await h.reason('M39.A09', { assetId: 'nope' }, 'not_found')
    await h.reason('M39.A09', { assetId: 'asset-guide', createdByUserId: 'nope' }, 'not_found')
  })

  it('M39.A10 smoke deletes an unreferenced asset and its links', async () => {
    await h.ok('M39.A09', { assetId: 'asset-unused' })
    const out = await h.ok('M39.A10', { assetId: 'asset-unused', expectedVersion: 1 })
    expect(out).toEqual({ deletedAssetId: 'asset-unused', removedAccessLinks: 1 })
    expect(h.repos().mediaAssets.get('asset-unused')).toBeUndefined()
    expect(h.repos().assetAccessLinks.count({ assetId: 'asset-unused' })).toBe(0)
    await h.reason('M39.A02', { assetId: 'asset-unused' }, 'not_found')
  })
  it('M39.A10 invalid: referenced asset, stale version, unknown id, bad input', async () => {
    await h.reason('M39.A10', { assetId: 'asset-hero' }, 'invalid_state')
    expect(h.repos().mediaAssets.get('asset-hero')).toBeDefined()
    await h.reason('M39.A10', { assetId: 'asset-unused', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M39.A10', { assetId: 'nope' }, 'not_found')
    await h.invalid('M39.A10', {}, 'assetId')
  })
})

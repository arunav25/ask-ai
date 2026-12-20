import { z } from 'zod'
import { type MediaAsset, fakeChecksum } from '../domain/batchF.js'
import { defineAction, defineModule } from '../registry/types.js'
import { uuidGenerator } from '../runtime.js'
import { checkVersion, id, invalid, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M39'
type R = ReturnType<typeof kit>['r']
const MAX_BYTES = 104_857_600
const fileName = z.string().trim().min(1).max(150).regex(/^[^/\\\0]+$/, 'A file name cannot contain slashes')
const mimeType = z.string().trim().toLowerCase().regex(/^[a-z]+\/[a-z0-9.+-]+$/, 'Use a MIME type such as image/png').max(100)
const sizeBytes = z.number().int().min(0).max(MAX_BYTES)
const folder = z.string().trim().max(200).regex(/^\/([a-z0-9._-]+(\/[a-z0-9._-]+)*)?$/i, 'Use a path such as /brand/logos')
const altText = z.string().trim().max(300)
const assetOut = z.object({
  id: z.string(), version: z.number().int(), fileName: z.string(), mimeType: z.string(), sizeBytes: z.number().int(),
  folder: z.string(), altText: z.string(), checksum: z.string(), fileVersion: z.number().int(), uploadedByUserId: z.string(),
})
const toAsset = (a: MediaAsset) => ({
  id: a.id, version: a.version, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes,
  folder: a.folder, altText: a.altText, checksum: a.checksum, fileVersion: a.fileVersion, uploadedByUserId: a.uploadedByUserId,
})
const refOut = z.object({ kind: z.enum(['landing_page_section', 'blog_cover', 'lesson']), id: z.string(), ownerId: z.string(), label: z.string() })

function assertNameFree(r: R, folderPath: string, name: string, exceptId?: string): void {
  const hit = r.mediaAssets.find({ folder: folderPath, fileName: name })
  if (hit && hit.id !== exceptId) throw invalid('name_taken', 'A file with this name already exists in the folder.', { folder: folderPath })
}

/** Every record that points at the asset: page sections, blog covers and course lessons. */
function referencesOf(r: R, assetId: string): Array<z.infer<typeof refOut>> {
  const out: Array<z.infer<typeof refOut>> = []
  for (const s of r.pageSections.list({ where: { mediaAssetId: assetId }, orderBy: 'id' })) {
    out.push({ kind: 'landing_page_section', id: s.id, ownerId: s.landingPageId, label: r.landingPages.get(s.landingPageId)?.name ?? s.landingPageId })
  }
  for (const p of r.blogPosts.list({ where: { coverAssetId: assetId }, orderBy: 'id' })) out.push({ kind: 'blog_cover', id: p.id, ownerId: p.id, label: p.title })
  for (const l of r.lessons.list({ where: { mediaAssetId: assetId }, orderBy: 'id' })) out.push({ kind: 'lesson', id: l.id, ownerId: l.courseId, label: l.title })
  return out
}

export default defineModule({
  id: M,
  name: 'Media Assets',
  description: 'Catalog files used by pages, posts and lessons.',
  actions: [
    defineAction({
      id: 'M39.A01', moduleId: M, name: 'Upload media asset',
      description: 'Register an uploaded file as a media asset. Simulated: only the metadata is stored.',
      input: z.strictObject({ fileName, mimeType, sizeBytes, folder: folder.optional(), altText: altText.optional(), uploadedByUserId: id }),
      output: assetOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const u = need(r.users, input.uploadedByUserId, 'uploadedByUserId')
          if (!u.active) throw invalid('uploader_inactive', 'The uploader must be an active user.', { field: 'uploadedByUserId' })
          const f = input.folder ?? '/'
          assertNameFree(r, f, input.fileName)
          return toAsset(r.mediaAssets.insert({
            fileName: input.fileName, mimeType: input.mimeType, sizeBytes: input.sizeBytes, folder: f, altText: input.altText ?? '',
            checksum: fakeChecksum(input.fileName, input.sizeBytes, 1), fileVersion: 1, uploadedByUserId: u.id,
          }))
        })
      },
    }),
    defineAction({
      id: 'M39.A02', moduleId: M, name: 'Get asset metadata',
      description: 'Get a media asset with its uploader, reference count and live access links.',
      input: z.strictObject({ assetId: id }),
      output: assetOut.extend({ uploaderName: z.string().nullable(), referenceCount: z.number().int(), activeAccessLinks: z.number().int() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r, now } = kit(ctx)
        const a = need(r.mediaAssets, input.assetId, 'assetId')
        const live = r.assetAccessLinks.list({ where: { assetId: a.id } }).filter((l) => Date.parse(l.expiresAt) > now().getTime()).length
        return { ...toAsset(a), uploaderName: r.users.get(a.uploadedByUserId)?.name ?? null, referenceCount: referencesOf(r, a.id).length, activeAccessLinks: live }
      },
    }),
    defineAction({
      id: 'M39.A03', moduleId: M, name: 'Search media assets',
      description: 'Search media assets by file name or alt text, folder and MIME type or family.',
      input: z.strictObject({
        query: z.string().trim().min(1).max(100).optional(), folder: folder.optional(),
        mimeType: z.string().trim().toLowerCase().regex(/^[a-z]+(\/[a-z0-9.+-]+)?$/, 'Use image or image/png').max(100).optional(), ...pageIn,
      }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), fileName: z.string(), mimeType: z.string(), sizeBytes: z.number().int(), folder: z.string(), altText: z.string() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("(t.file_name LIKE ? ESCAPE '\\' OR t.alt_text LIKE ? ESCAPE '\\')"); const l = like(input.query); params.push(l, l) }
        if (input.folder) { where.push('t.folder = ?'); params.push(input.folder) }
        if (input.mimeType) {
          if (input.mimeType.includes('/')) { where.push('t.mime_type = ?'); params.push(input.mimeType) }
          else { where.push("t.mime_type LIKE ? ESCAPE '\\'"); params.push(`${like(input.mimeType).slice(0, -1)}/%`) }
        }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.file_name AS fileName, t.mime_type AS mimeType, t.size_bytes AS sizeBytes, t.folder AS folder, t.alt_text AS altText',
          from: 'media_assets t', where, params, order: 't.folder, t.file_name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M39.A04', moduleId: M, name: 'Rename media asset',
      description: 'Change the file name of a media asset. Names stay unique within a folder.',
      input: z.strictObject({ assetId: id, fileName, expectedVersion: ver }),
      output: assetOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          checkVersion(a, input.expectedVersion)
          assertNameFree(r, a.folder, input.fileName, a.id)
          return toAsset(patch(r.mediaAssets, a, input.expectedVersion, { fileName: input.fileName }))
        })
      },
    }),
    defineAction({
      id: 'M39.A05', moduleId: M, name: 'Set asset alt text',
      description: 'Set the alt text of a media asset. An empty string clears it.',
      input: z.strictObject({ assetId: id, altText, expectedVersion: ver }),
      output: assetOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          checkVersion(a, input.expectedVersion)
          return toAsset(patch(r.mediaAssets, a, input.expectedVersion, { altText: input.altText }))
        })
      },
    }),
    defineAction({
      id: 'M39.A06', moduleId: M, name: 'Move asset to folder',
      description: 'Move a media asset to another folder. The name must be free there.',
      input: z.strictObject({ assetId: id, folder, expectedVersion: ver }),
      output: assetOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          checkVersion(a, input.expectedVersion)
          if (a.folder === input.folder) return toAsset(a)
          assertNameFree(r, input.folder, a.fileName, a.id)
          return toAsset(patch(r.mediaAssets, a, input.expectedVersion, { folder: input.folder }))
        })
      },
    }),
    defineAction({
      id: 'M39.A07', moduleId: M, name: 'Replace asset file',
      description: 'Replace the stored file of an asset with new content of the same media family. References keep working. Simulated: metadata only.',
      input: z.strictObject({ assetId: id, mimeType: mimeType.optional(), sizeBytes, expectedVersion: ver }),
      output: assetOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          checkVersion(a, input.expectedVersion)
          const mime = input.mimeType ?? a.mimeType
          if (mime.split('/')[0] !== a.mimeType.split('/')[0]) throw invalid('mime_family_changed', 'The new file must be of the same media family.', { field: 'mimeType', current: a.mimeType })
          const next = a.fileVersion + 1
          return toAsset(patch(r.mediaAssets, a, input.expectedVersion, { mimeType: mime, sizeBytes: input.sizeBytes, fileVersion: next, checksum: fakeChecksum(a.fileName, input.sizeBytes, next) }))
        })
      },
    }),
    defineAction({
      id: 'M39.A08', moduleId: M, name: 'List asset references',
      description: 'List landing page sections, blog covers and lessons that use a media asset.',
      input: z.strictObject({ assetId: id }),
      output: z.object({ assetId: z.string(), total: z.number().int(), items: z.array(refOut) }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const a = need(r.mediaAssets, input.assetId, 'assetId')
        const items = referencesOf(r, a.id)
        return { assetId: a.id, total: items.length, items }
      },
    }),
    defineAction({
      id: 'M39.A09', moduleId: M, name: 'Generate asset access link',
      description: 'Create a time-limited download link for an asset. Simulated: the link is a local record and the URL is not served.',
      input: z.strictObject({ assetId: id, ttlHours: z.number().int().min(1).max(720).default(24), createdByUserId: id.optional() }),
      output: z.object({ linkId: z.string(), assetId: z.string(), url: z.string(), expiresAt: z.string() }),
      // external: the link grants anyone who holds it access to the file.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, now } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          if (input.createdByUserId) need(r.users, input.createdByUserId, 'createdByUserId')
          const linkId = uuidGenerator.next()
          const token = `tok_${linkId.replace(/-/g, '')}`
          const expiresAt = new Date(now().getTime() + input.ttlHours * 3_600_000).toISOString()
          r.assetAccessLinks.insert({ id: linkId, assetId: a.id, token, expiresAt, createdByUserId: input.createdByUserId ?? null })
          return { linkId, assetId: a.id, url: `https://assets.example.test/a/${token}`, expiresAt }
        })
      },
    }),
    defineAction({
      id: 'M39.A10', moduleId: M, name: 'Delete unreferenced asset',
      description: 'Delete a media asset and its access links when no page, post or lesson uses it.',
      input: z.strictObject({ assetId: id, expectedVersion: ver }),
      output: z.object({ deletedAssetId: z.string(), removedAccessLinks: z.number().int() }),
      // destructive: the asset record and its links are removed for good.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const a = need(r.mediaAssets, input.assetId, 'assetId')
          checkVersion(a, input.expectedVersion)
          const refs = referencesOf(r, a.id)
          if (refs.length) throw invalid('asset_in_use', 'The asset is still referenced.', { referenceCount: refs.length })
          const removedAccessLinks = r.assetAccessLinks.count({ assetId: a.id })
          r.deleteMediaAsset(a.id)
          return { deletedAssetId: a.id, removedAccessLinks }
        })
      },
    }),
  ],
})

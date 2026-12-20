import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { MediaAsset } from '../domain/types.js'
import { defineModule } from '../registry/index.js'
import { actFor, AssetReferenceSchema, assetReferences, checkVersion, conflict, deleteWhere, ExpectedVersion, Id, invalid, Limit, matches, need, newId, nowIso, Offset, paginate, patchRow, withRepos } from './_web/shared.js'

const M = 'M39'
const act = actFor(M)

const MAX_BYTES = 25 * 1024 * 1024
const MIME = /^(image\/(png|jpeg|gif|webp|svg\+xml)|application\/(pdf|zip)|text\/(plain|csv)|video\/mp4)$/
const Folder = z.string().trim().max(200).regex(/^\/([a-z0-9_-]+(\/[a-z0-9_-]+)*)?$/i, 'must be an absolute folder path such as /brand/logos')
const Name = z.string().trim().min(1).max(150).regex(/^[^/\\]+$/, 'must not contain slashes')
const MimeType = z.string().regex(MIME, 'unsupported media type')
const FileInput = {
  content: z.string().max(MAX_BYTES).optional(),
  sizeBytes: z.number().int().min(0).max(MAX_BYTES).optional(),
}

const AssetOut = z.object({
  id: z.string(), name: z.string(), folder: z.string(), mimeType: z.string(), sizeBytes: z.number(), checksum: z.string(),
  altText: z.string().nullable(), uploadedBy: z.string(), fileVersion: z.number(), version: z.number(),
})
const toOut = (a: MediaAsset): z.input<typeof AssetOut> => ({
  id: a.id, name: a.name, folder: a.folder, mimeType: a.mimeType, sizeBytes: a.sizeBytes, checksum: a.checksum,
  altText: a.altText, uploadedBy: a.uploadedBy, fileVersion: a.fileVersion, version: a.version,
})

/** Simulated file body: real content when given, otherwise a declared size. Nothing is stored on disk. */
function fileOf(name: string, mimeType: string, f: { content?: string | undefined; sizeBytes?: number | undefined }, nonce: string): { sizeBytes: number; checksum: string } {
  if (f.content === undefined && f.sizeBytes === undefined) throw invalid('Give content or sizeBytes.', { field: 'sizeBytes' })
  const sizeBytes = f.content !== undefined ? Buffer.byteLength(f.content) : f.sizeBytes!
  const hash = createHash('sha256').update(f.content ?? `${name}:${mimeType}:${sizeBytes}:${nonce}`).digest('hex')
  return { sizeBytes, checksum: `sha256:${hash}` }
}

export default defineModule({
  id: M,
  name: 'Media Assets',
  description: 'Store and organize images and downloadable files.',
  actions: [
    act(1, 'Upload media asset', 'Simulated upload. Records asset metadata locally from the given content or size. Nothing is stored remotely.', ['write'],
      z.object({ name: Name, folder: Folder.default('/'), mimeType: MimeType, uploadedBy: Id, altText: z.string().trim().max(300).optional(), ...FileInput }),
      AssetOut,
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.users.get(i.uploadedBy), 'User', i.uploadedBy)
        if (i.altText !== undefined && !i.mimeType.startsWith('image/')) throw invalid('Alt text only applies to images.', { field: 'altText' })
        if (r.mediaAssets.find({ folder: i.folder, name: i.name })) throw conflict('conflict', `A file named ${i.name} already exists in ${i.folder}.`)
        const f = fileOf(i.name, i.mimeType, i, 'upload')
        return toOut(r.mediaAssets.insert({ id: newId('asset'), name: i.name, folder: i.folder, mimeType: i.mimeType, sizeBytes: f.sizeBytes, checksum: f.checksum, altText: i.altText ?? null, uploadedBy: i.uploadedBy, fileVersion: 1 }))
      })),
    act(2, 'Get asset metadata', 'Return metadata of one asset, its uploader and how many pages and posts use it.', ['read'],
      z.object({ assetId: Id }),
      AssetOut.extend({ uploaderName: z.string().nullable(), referenceCount: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        return { ...toOut(a), uploaderName: r.users.get(a.uploadedBy)?.name ?? null, referenceCount: assetReferences(r, a.id).length }
      })),
    act(3, 'Search media assets', 'Search assets by name, folder or media type prefix. An empty result is valid.', ['read'],
      z.object({ query: z.string().trim().max(100).optional(), folder: Folder.optional(), mimeTypePrefix: z.string().trim().max(50).optional(), limit: Limit, offset: Offset }),
      z.object({ assets: z.array(AssetOut.pick({ id: true, name: true, folder: true, mimeType: true, sizeBytes: true, altText: true })), total: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const rows = r.mediaAssets.list({ where: i.folder ? { folder: i.folder } : {}, orderBy: 'name' }).filter((a) => matches(i.query, a.name) && (!i.mimeTypePrefix || a.mimeType.startsWith(i.mimeTypePrefix)))
        const { items, total } = paginate(rows, i.limit, i.offset)
        return { total, assets: items.map((a) => ({ id: a.id, name: a.name, folder: a.folder, mimeType: a.mimeType, sizeBytes: a.sizeBytes, altText: a.altText })) }
      })),
    act(4, 'Rename media asset', 'Change the file name of an asset. The name must be free in its folder.', ['write'],
      z.object({ assetId: Id, name: Name, expectedVersion: ExpectedVersion }),
      AssetOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        const clash = r.mediaAssets.find({ folder: a.folder, name: i.name })
        if (clash && clash.id !== a.id) throw conflict('conflict', `A file named ${i.name} already exists in ${a.folder}.`)
        return toOut(patchRow(r.mediaAssets, 'Media asset', i.assetId, i.expectedVersion, { name: i.name }))
      })),
    act(5, 'Set asset alt text', 'Set the alt text of an image. An empty string clears it.', ['write'],
      z.object({ assetId: Id, altText: z.string().trim().max(300), expectedVersion: ExpectedVersion }),
      AssetOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        if (!a.mimeType.startsWith('image/')) throw invalid('Alt text only applies to images.', { mimeType: a.mimeType })
        return toOut(patchRow(r.mediaAssets, 'Media asset', i.assetId, i.expectedVersion, { altText: i.altText === '' ? null : i.altText }))
      })),
    act(6, 'Move asset to folder', 'Move an asset to another folder. The name must be free there.', ['write'],
      z.object({ assetId: Id, folder: Folder, expectedVersion: ExpectedVersion }),
      AssetOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        const clash = r.mediaAssets.find({ folder: i.folder, name: a.name })
        if (clash && clash.id !== a.id) throw conflict('conflict', `A file named ${a.name} already exists in ${i.folder}.`)
        return toOut(patchRow(r.mediaAssets, 'Media asset', i.assetId, i.expectedVersion, { folder: i.folder }))
      })),
    act(7, 'Replace asset file', 'Simulated file replacement. Keeps the asset ID and references, updates size and checksum, and raises the file version. The media type must stay the same.', ['write'],
      z.object({ assetId: Id, mimeType: MimeType, expectedVersion: ExpectedVersion, ...FileInput }),
      AssetOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        checkVersion(a, i.expectedVersion, 'Media asset')
        if (i.mimeType !== a.mimeType) throw invalid('The new file must have the same media type.', { expected: a.mimeType, given: i.mimeType })
        const f = fileOf(a.name, a.mimeType, i, `v${a.fileVersion + 1}`)
        return toOut(r.mediaAssets.update(a.id, a.version, { sizeBytes: f.sizeBytes, checksum: f.checksum, fileVersion: a.fileVersion + 1 }))
      })),
    act(8, 'List asset references', 'List the landing pages and blog posts that use an asset. An unused asset returns an empty list.', ['read'],
      z.object({ assetId: Id }),
      z.object({ assetId: z.string(), references: z.array(AssetReferenceSchema) }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        return { assetId: i.assetId, references: assetReferences(r, i.assetId) }
      })),
    act(9, 'Generate asset access link', 'Simulated link. Records an expiring access link locally. Nothing is shared or sent.', ['external'],
      z.object({ assetId: Id, ttlMinutes: z.number().int().min(1).max(10_080).default(60), createdBy: Id.optional() }),
      z.object({ linkId: z.string(), assetId: z.string(), url: z.string(), expiresAt: z.string() }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        if (i.createdBy) need(r.users.get(i.createdBy), 'User', i.createdBy)
        const token = randomUUID().replaceAll('-', '')
        const expiresAt = new Date(ctx.clock.now().getTime() + i.ttlMinutes * 60_000).toISOString()
        const link = r.assetAccessLinks.insert({ id: newId('link'), assetId: i.assetId, token, url: `https://assets.example.invalid/dl/${token}`, expiresAt, createdBy: i.createdBy ?? null, createdAt: nowIso(ctx) })
        return { linkId: link.id, assetId: link.assetId, url: link.url, expiresAt: link.expiresAt }
      })),
    act(10, 'Delete unreferenced asset', 'Delete an asset and its access links. Refused while a landing page or post uses it.', ['destructive'],
      z.object({ assetId: Id, expectedVersion: ExpectedVersion }),
      z.object({ deletedAssetId: z.string(), removedLinks: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const a = need(r.mediaAssets.get(i.assetId), 'Media asset', i.assetId)
        checkVersion(a, i.expectedVersion, 'Media asset')
        const refs = assetReferences(r, a.id)
        if (refs.length) throw conflict('asset_in_use', `The asset is still used by ${refs.map((x) => `${x.kind.replace('_', ' ')} ${x.title}`).join(', ')} and cannot be deleted.`, { references: refs })
        const removedLinks = deleteWhere(ctx, 'asset_access_links', 'asset_id', a.id)
        deleteWhere(ctx, 'media_assets', 'id', a.id)
        return { deletedAssetId: a.id, removedLinks }
      })),
  ],
})

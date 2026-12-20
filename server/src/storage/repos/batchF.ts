import type * as F from '../../domain/batchF.js'
import type { BaseRow } from '../../domain/types.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'

const SPECS = {
  websites: { table: 'websites', columns: ['name', 'domain', 'status', 'homePageId', 'navigationJson', 'seoJson', 'publishedAt'] },
  websitePages: { table: 'website_pages', columns: ['websiteId', 'title', 'slug', 'landingPageId', 'position'] },
  funnels: { table: 'funnels', columns: ['name', 'description', 'status', 'goalStepId', 'goalLabel', 'publishedAt'] },
  funnelSteps: { table: 'funnel_steps', columns: ['funnelId', 'name', 'position', 'landingPageId'] },
  funnelEvents: { table: 'funnel_events', columns: ['funnelId', 'stepId', 'contactId', 'occurredAt'] },
  landingPages: { table: 'landing_pages', columns: ['name', 'slug', 'title', 'status', 'formId', 'seoJson', 'publishedAt'] },
  pageSections: { table: 'page_sections', columns: ['landingPageId', 'kind', 'heading', 'body', 'position', 'mediaAssetId'] },
  blogPosts: {
    table: 'blog_posts',
    columns: ['title', 'slug', 'excerpt', 'body', 'status', 'authorUserId', 'categoriesJson', 'seoJson', 'coverAssetId', 'scheduledFor', 'publishedAt'],
  },
  mediaAssets: { table: 'media_assets', columns: ['fileName', 'mimeType', 'sizeBytes', 'folder', 'altText', 'checksum', 'fileVersion', 'uploadedByUserId'] },
  assetAccessLinks: { table: 'asset_access_links', columns: ['assetId', 'token', 'expiresAt', 'createdByUserId'] },
} satisfies Record<string, TableSpec>

export interface BatchFRepos {
  websites: EntityRepo<F.Website>
  websitePages: EntityRepo<F.WebsitePage>
  funnels: EntityRepo<F.Funnel>
  funnelSteps: EntityRepo<F.FunnelStep>
  funnelEvents: EntityRepo<F.FunnelEvent>
  landingPages: EntityRepo<F.LandingPage>
  pageSections: EntityRepo<F.PageSection>
  blogPosts: EntityRepo<F.BlogPost>
  mediaAssets: EntityRepo<F.MediaAsset>
  assetAccessLinks: EntityRepo<F.AssetAccessLink>
  /** Hard delete of one funnel step and its events, scoped to the workspace. */
  deleteFunnelStep(id: string): void
  /** Hard delete of a media asset and its access links, scoped to the workspace. Returns whether the asset was removed. */
  deleteMediaAsset(id: string): boolean
}

export function createBatchFRepos(db: Db, clock: Clock, ids: IdGenerator, ws: string): BatchFRepos {
  const make = <R extends BaseRow>(spec: TableSpec): EntityRepo<R> => createEntityRepo<R>(db, clock, ids, ws, spec)
  return {
    websites: make(SPECS.websites),
    websitePages: make(SPECS.websitePages),
    funnels: make(SPECS.funnels),
    funnelSteps: make(SPECS.funnelSteps),
    funnelEvents: make(SPECS.funnelEvents),
    landingPages: make(SPECS.landingPages),
    pageSections: make(SPECS.pageSections),
    blogPosts: make(SPECS.blogPosts),
    mediaAssets: make(SPECS.mediaAssets),
    assetAccessLinks: make(SPECS.assetAccessLinks),
    deleteFunnelStep: (id) => {
      db.run('DELETE FROM funnel_events WHERE step_id = ? AND workspace_id = ?', id, ws)
      db.run('DELETE FROM funnel_steps WHERE id = ? AND workspace_id = ?', id, ws)
    },
    deleteMediaAsset: (id) => {
      db.run('DELETE FROM asset_access_links WHERE asset_id = ? AND workspace_id = ?', id, ws)
      return db.run('DELETE FROM media_assets WHERE id = ? AND workspace_id = ?', id, ws).changes > 0
    },
  }
}

import * as D from '../../domain/batchF.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration016: MigrationDefinition = {
  version: 16,
  name: 'websites_content',
  up(db) {
    db.exec(`
      CREATE TABLE media_assets (${BASE_COLUMNS},
        file_name TEXT NOT NULL, mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        folder TEXT NOT NULL DEFAULT '/', alt_text TEXT NOT NULL DEFAULT '',
        checksum TEXT NOT NULL, file_version INTEGER NOT NULL DEFAULT 1,
        uploaded_by_user_id TEXT NOT NULL REFERENCES users(id),
        UNIQUE (workspace_id, folder, file_name)
      );
      CREATE INDEX idx_media_assets_folder ON media_assets(folder);
      CREATE TABLE asset_access_links (${BASE_COLUMNS},
        asset_id TEXT NOT NULL REFERENCES media_assets(id),
        token TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
        created_by_user_id TEXT REFERENCES users(id)
      );
      CREATE TABLE landing_pages (${BASE_COLUMNS},
        name TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN (${inList(D.PAGE_STATUSES)})),
        form_id TEXT REFERENCES forms(id),
        seo_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(seo_json)),
        published_at TEXT,
        UNIQUE (workspace_id, slug)
      );
      CREATE TABLE page_sections (${BASE_COLUMNS},
        landing_page_id TEXT NOT NULL REFERENCES landing_pages(id),
        kind TEXT NOT NULL CHECK (kind IN (${inList(D.SECTION_KINDS)})),
        heading TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL,
        media_asset_id TEXT REFERENCES media_assets(id)
      );
      CREATE INDEX idx_page_sections_page ON page_sections(landing_page_id, position);
      CREATE INDEX idx_page_sections_asset ON page_sections(media_asset_id);
      CREATE TABLE websites (${BASE_COLUMNS},
        name TEXT NOT NULL, domain TEXT,
        status TEXT NOT NULL CHECK (status IN (${inList(D.SITE_STATUSES)})),
        home_page_id TEXT REFERENCES website_pages(id),
        navigation_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(navigation_json)),
        seo_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(seo_json)),
        published_at TEXT,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE website_pages (${BASE_COLUMNS},
        website_id TEXT NOT NULL REFERENCES websites(id),
        title TEXT NOT NULL, slug TEXT NOT NULL, position INTEGER NOT NULL,
        landing_page_id TEXT REFERENCES landing_pages(id),
        UNIQUE (website_id, slug)
      );
      CREATE TABLE funnels (${BASE_COLUMNS},
        name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN (${inList(D.FUNNEL_STATUSES)})),
        goal_step_id TEXT REFERENCES funnel_steps(id), goal_label TEXT, published_at TEXT,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE funnel_steps (${BASE_COLUMNS},
        funnel_id TEXT NOT NULL REFERENCES funnels(id),
        name TEXT NOT NULL, position INTEGER NOT NULL,
        landing_page_id TEXT REFERENCES landing_pages(id)
      );
      CREATE INDEX idx_funnel_steps_funnel ON funnel_steps(funnel_id, position);
      CREATE TABLE funnel_events (${BASE_COLUMNS},
        funnel_id TEXT NOT NULL REFERENCES funnels(id),
        step_id TEXT NOT NULL REFERENCES funnel_steps(id),
        contact_id TEXT REFERENCES contacts(id), occurred_at TEXT NOT NULL
      );
      CREATE INDEX idx_funnel_events_funnel ON funnel_events(funnel_id, step_id);
      CREATE TABLE blog_posts (${BASE_COLUMNS},
        title TEXT NOT NULL, slug TEXT NOT NULL, excerpt TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN (${inList(D.POST_STATUSES)})),
        author_user_id TEXT NOT NULL REFERENCES users(id),
        categories_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(categories_json)),
        seo_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(seo_json)),
        cover_asset_id TEXT REFERENCES media_assets(id),
        scheduled_for TEXT, published_at TEXT,
        UNIQUE (workspace_id, slug)
      );
      CREATE INDEX idx_blog_posts_status ON blog_posts(status);
      CREATE INDEX idx_blog_posts_cover ON blog_posts(cover_asset_id);
    `)
  },
}

export default migration016

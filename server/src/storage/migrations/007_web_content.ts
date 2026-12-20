import type { Migration } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const WEBSITE_STATUSES = ['draft', 'published', 'unpublished'] as const
export const POST_STATUSES = ['draft', 'scheduled', 'published', 'unpublished'] as const
export const FUNNEL_STATUSES = ['draft', 'published'] as const

export const migration007: Migration = {
  version: 7,
  name: 'web_content',
  up(db) {
    db.exec(`
      CREATE TABLE forms (${BASE_COLUMNS},
        name        TEXT NOT NULL,
        description TEXT
      );
      CREATE TABLE media_assets (${BASE_COLUMNS},
        name         TEXT NOT NULL,
        folder       TEXT NOT NULL DEFAULT '/',
        mime_type    TEXT NOT NULL,
        size_bytes   INTEGER NOT NULL CHECK (size_bytes >= 0),
        checksum     TEXT NOT NULL,
        alt_text     TEXT,
        uploaded_by  TEXT NOT NULL REFERENCES users(id),
        file_version INTEGER NOT NULL DEFAULT 1 CHECK (file_version >= 1)
      );
      CREATE INDEX idx_assets_folder ON media_assets(workspace_id, folder);
      CREATE TABLE asset_access_links (${BASE_COLUMNS},
        asset_id   TEXT NOT NULL REFERENCES media_assets(id),
        token      TEXT NOT NULL UNIQUE,
        url        TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_by TEXT REFERENCES users(id)
      );
      CREATE TABLE websites (${BASE_COLUMNS},
        name            TEXT NOT NULL,
        domain          TEXT NOT NULL,
        owner_id        TEXT REFERENCES users(id),
        status          TEXT NOT NULL CHECK (status IN (${inList(WEBSITE_STATUSES)})),
        home_page_id    TEXT,
        navigation      TEXT NOT NULL DEFAULT '[]',
        seo_title       TEXT,
        seo_description TEXT,
        published_at    TEXT,
        UNIQUE (workspace_id, domain)
      );
      CREATE TABLE blog_categories (${BASE_COLUMNS},
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        UNIQUE (workspace_id, slug)
      );
      CREATE TABLE landing_pages (${BASE_COLUMNS},
        title           TEXT NOT NULL,
        slug            TEXT NOT NULL,
        headline        TEXT,
        body            TEXT,
        status          TEXT NOT NULL CHECK (status IN (${inList(WEBSITE_STATUSES)})),
        form_id         TEXT REFERENCES forms(id),
        hero_asset_id   TEXT REFERENCES media_assets(id),
        seo_title       TEXT,
        seo_description TEXT,
        published_at    TEXT,
        UNIQUE (workspace_id, slug)
      );
      CREATE TABLE landing_page_sections (${BASE_COLUMNS},
        page_id  TEXT NOT NULL REFERENCES landing_pages(id),
        position INTEGER NOT NULL CHECK (position >= 1),
        kind     TEXT NOT NULL,
        content  TEXT NOT NULL
      );
      CREATE INDEX idx_sections_page ON landing_page_sections(page_id, position);
      CREATE TABLE site_pages (${BASE_COLUMNS},
        website_id      TEXT NOT NULL REFERENCES websites(id),
        title           TEXT NOT NULL,
        path            TEXT NOT NULL,
        landing_page_id TEXT REFERENCES landing_pages(id),
        UNIQUE (website_id, path)
      );
      CREATE TABLE funnels (${BASE_COLUMNS},
        name           TEXT NOT NULL,
        description    TEXT,
        website_id     TEXT REFERENCES websites(id),
        status         TEXT NOT NULL CHECK (status IN (${inList(FUNNEL_STATUSES)})),
        goal_kind      TEXT CHECK (goal_kind IS NULL OR goal_kind IN ('step_reached','form_submitted','purchase')),
        goal_step_id   TEXT,
        goal_value_cents INTEGER CHECK (goal_value_cents IS NULL OR goal_value_cents >= 0),
        published_at   TEXT
      );
      CREATE TABLE funnel_steps (${BASE_COLUMNS},
        funnel_id       TEXT NOT NULL REFERENCES funnels(id),
        position        INTEGER NOT NULL CHECK (position >= 1),
        name            TEXT NOT NULL,
        landing_page_id TEXT REFERENCES landing_pages(id)
      );
      CREATE INDEX idx_steps_funnel ON funnel_steps(funnel_id, position);
      CREATE TABLE funnel_events (${BASE_COLUMNS},
        funnel_id   TEXT NOT NULL REFERENCES funnels(id),
        step_id     TEXT NOT NULL REFERENCES funnel_steps(id),
        contact_id  TEXT NOT NULL REFERENCES contacts(id),
        kind        TEXT NOT NULL CHECK (kind IN ('visit','conversion')),
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX idx_events_funnel ON funnel_events(funnel_id, step_id, kind);
      CREATE TABLE blog_posts (${BASE_COLUMNS},
        title           TEXT NOT NULL,
        slug            TEXT NOT NULL,
        body            TEXT NOT NULL,
        excerpt         TEXT,
        author_id       TEXT REFERENCES users(id),
        status          TEXT NOT NULL CHECK (status IN (${inList(POST_STATUSES)})),
        categories      TEXT NOT NULL DEFAULT '[]',
        cover_asset_id  TEXT REFERENCES media_assets(id),
        seo_title       TEXT,
        seo_description TEXT,
        scheduled_at    TEXT,
        published_at    TEXT,
        UNIQUE (workspace_id, slug)
      );
      CREATE INDEX idx_posts_author ON blog_posts(author_id);
    `)
  },
}

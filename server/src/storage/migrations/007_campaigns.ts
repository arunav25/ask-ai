import { CAMPAIGN_EVENT_TYPES, CAMPAIGN_STATUSES, CHANNELS } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

/** Extends the attribution campaigns with a lifecycle, and adds audience, steps and events. Additive only. */
export const migration007: MigrationDefinition = {
  version: 7,
  name: 'campaigns',
  up(db) {
    db.exec(`
      ALTER TABLE campaigns ADD COLUMN status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (${inList(CAMPAIGN_STATUSES)}));
      ALTER TABLE campaigns ADD COLUMN goal TEXT;
      ALTER TABLE campaigns ADD COLUMN starts_at TEXT;
      ALTER TABLE campaigns ADD COLUMN ends_at TEXT;
      ALTER TABLE campaigns ADD COLUMN launched_at TEXT;
      UPDATE campaigns SET status = 'active', launched_at = created_at;
      CREATE TABLE campaign_audience_members (${BASE_COLUMNS},
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        contact_id  TEXT NOT NULL REFERENCES contacts(id),
        UNIQUE (campaign_id, contact_id)
      );
      CREATE INDEX idx_camp_audience_contact ON campaign_audience_members(contact_id);
      CREATE TABLE campaign_steps (${BASE_COLUMNS},
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL CHECK (position >= 1),
        channel     TEXT NOT NULL CHECK (channel IN (${inList(CHANNELS)})),
        template_id TEXT NOT NULL REFERENCES message_templates(id),
        delay_hours INTEGER NOT NULL DEFAULT 0 CHECK (delay_hours BETWEEN 0 AND 720),
        UNIQUE (campaign_id, position)
      );
      CREATE TABLE campaign_events (${BASE_COLUMNS},
        campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        contact_id  TEXT REFERENCES contacts(id),
        step_id     TEXT REFERENCES campaign_steps(id),
        type        TEXT NOT NULL CHECK (type IN (${inList(CAMPAIGN_EVENT_TYPES)})),
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX idx_camp_events ON campaign_events(campaign_id, type);
    `)
  },
}

export default migration007

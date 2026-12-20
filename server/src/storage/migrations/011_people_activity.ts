import { RELATIONSHIP_TYPES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration011: MigrationDefinition = {
  version: 11,
  name: 'people_activity',
  up(db) {
    db.exec(`
      ALTER TABLE contacts ADD COLUMN communication_preferences TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE contacts ADD COLUMN merged_into_id TEXT REFERENCES contacts(id);
      CREATE INDEX idx_contacts_email_lower ON contacts(workspace_id, lower(email));
      CREATE INDEX idx_contacts_owner ON contacts(owner_id);
      ALTER TABLE companies ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
      ALTER TABLE companies ADD COLUMN account_manager_id TEXT REFERENCES users(id);
      ALTER TABLE companies ADD COLUMN merged_into_id TEXT REFERENCES companies(id);
      ALTER TABLE leads ADD COLUMN score INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100);
      ALTER TABLE leads ADD COLUMN qualification_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE leads ADD COLUMN disqualified_reason TEXT;
      ALTER TABLE leads ADD COLUMN converted_opportunity_id TEXT;
      CREATE TABLE contact_relationships (${BASE_COLUMNS},
        contact_id         TEXT NOT NULL REFERENCES contacts(id),
        related_contact_id TEXT NOT NULL REFERENCES contacts(id),
        type               TEXT NOT NULL CHECK (type IN (${inList(RELATIONSHIP_TYPES)})),
        UNIQUE (workspace_id, contact_id, related_contact_id, type),
        CHECK (contact_id <> related_contact_id)
      );
      CREATE INDEX idx_relationships_related ON contact_relationships(related_contact_id);
      CREATE TABLE activity_events (${BASE_COLUMNS},
        entity_type TEXT NOT NULL,
        entity_id   TEXT NOT NULL,
        contact_id  TEXT REFERENCES contacts(id),
        kind        TEXT NOT NULL,
        summary     TEXT NOT NULL CHECK (length(summary) <= 200),
        actor_id    TEXT,
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX idx_activity_contact ON activity_events(workspace_id, contact_id, occurred_at DESC, id DESC);
      CREATE INDEX idx_activity_entity ON activity_events(workspace_id, entity_type, entity_id);
    `)
  },
}

export default migration011

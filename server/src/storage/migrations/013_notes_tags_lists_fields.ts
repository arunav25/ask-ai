import { CUSTOM_FIELD_TYPES, ENTITY_TYPES, SMART_LIST_MODULES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const ET = `CHECK (entity_type IN (${inList(ENTITY_TYPES)}))`

export const migration013: MigrationDefinition = {
  version: 13,
  name: 'notes_tags_lists_fields',
  up(db) {
    db.exec(`
      CREATE TABLE notes (${BASE_COLUMNS},
        title     TEXT,
        body      TEXT NOT NULL CHECK (length(body) <= 10000),
        pinned    INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
        author_id TEXT REFERENCES users(id)
      );
      CREATE TABLE note_revisions (${BASE_COLUMNS},
        note_id   TEXT NOT NULL REFERENCES notes(id),
        revision  INTEGER NOT NULL CHECK (revision >= 1),
        title     TEXT,
        body      TEXT NOT NULL,
        edited_by TEXT,
        UNIQUE (note_id, revision)
      );
      CREATE TABLE note_links (${BASE_COLUMNS},
        note_id     TEXT NOT NULL REFERENCES notes(id),
        entity_type TEXT NOT NULL ${ET},
        entity_id   TEXT NOT NULL,
        UNIQUE (note_id, entity_type, entity_id)
      );
      CREATE INDEX idx_note_links_entity ON note_links(entity_type, entity_id);
      CREATE TABLE tags (${BASE_COLUMNS},
        name     TEXT NOT NULL,
        name_key TEXT NOT NULL,
        color    TEXT NOT NULL CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
        UNIQUE (workspace_id, name_key)
      );
      CREATE TABLE tag_assignments (${BASE_COLUMNS},
        tag_id      TEXT NOT NULL REFERENCES tags(id),
        entity_type TEXT NOT NULL ${ET},
        entity_id   TEXT NOT NULL,
        UNIQUE (tag_id, entity_type, entity_id)
      );
      CREATE INDEX idx_tag_assignments_entity ON tag_assignments(entity_type, entity_id);
      CREATE TABLE smart_lists (${BASE_COLUMNS},
        name        TEXT NOT NULL,
        module      TEXT NOT NULL CHECK (module IN (${inList(SMART_LIST_MODULES)})),
        filter_json TEXT NOT NULL CHECK (json_valid(filter_json)),
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE custom_field_defs (${BASE_COLUMNS},
        module          TEXT NOT NULL CHECK (module IN (${inList(SMART_LIST_MODULES)})),
        key             TEXT NOT NULL CHECK (key GLOB '[a-z]*' AND length(key) <= 40),
        label           TEXT NOT NULL,
        type            TEXT NOT NULL CHECK (type IN (${inList(CUSTOM_FIELD_TYPES)})),
        help            TEXT,
        validation_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(validation_json)),
        options_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(options_json)),
        archived        INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
        UNIQUE (workspace_id, module, key)
      );
      CREATE TABLE custom_field_values (${BASE_COLUMNS},
        field_id    TEXT NOT NULL REFERENCES custom_field_defs(id),
        entity_type TEXT NOT NULL ${ET},
        entity_id   TEXT NOT NULL,
        value_text  TEXT NOT NULL,
        UNIQUE (field_id, entity_type, entity_id)
      );
      CREATE INDEX idx_cfv_entity ON custom_field_values(entity_type, entity_id);
    `)
  },
}

export default migration013

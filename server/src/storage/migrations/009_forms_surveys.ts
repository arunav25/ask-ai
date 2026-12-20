import { FIELD_TYPES, FORM_STATUSES, QUESTION_TYPES, SURVEY_STATUSES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration009: MigrationDefinition = {
  version: 9,
  name: 'forms_surveys',
  up(db) {
    db.exec(`
      CREATE TABLE forms (${BASE_COLUMNS},
        name         TEXT NOT NULL,
        description  TEXT,
        status       TEXT NOT NULL CHECK (status IN (${inList(FORM_STATUSES)})),
        published_at TEXT,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE form_fields (${BASE_COLUMNS},
        form_id  TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 1),
        key      TEXT NOT NULL,
        label    TEXT NOT NULL,
        type     TEXT NOT NULL CHECK (type IN (${inList(FIELD_TYPES)})),
        required INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        options  TEXT CHECK (options IS NULL OR json_valid(options)),
        rules    TEXT CHECK (rules IS NULL OR json_valid(rules)),
        UNIQUE (form_id, position),
        UNIQUE (form_id, key)
      );
      CREATE TABLE form_submissions (${BASE_COLUMNS},
        form_id      TEXT NOT NULL REFERENCES forms(id),
        contact_id   TEXT REFERENCES contacts(id),
        answers      TEXT NOT NULL CHECK (json_valid(answers)),
        submitted_at TEXT NOT NULL,
        simulated    INTEGER NOT NULL DEFAULT 1 CHECK (simulated IN (0, 1))
      );
      CREATE INDEX idx_form_submissions ON form_submissions(form_id, submitted_at);
      CREATE INDEX idx_form_submissions_contact ON form_submissions(contact_id);
      CREATE TABLE surveys (${BASE_COLUMNS},
        name         TEXT NOT NULL,
        description  TEXT,
        status       TEXT NOT NULL CHECK (status IN (${inList(SURVEY_STATUSES)})),
        published_at TEXT,
        closed_at    TEXT,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE survey_questions (${BASE_COLUMNS},
        survey_id TEXT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
        position  INTEGER NOT NULL CHECK (position >= 1),
        key       TEXT NOT NULL,
        prompt    TEXT NOT NULL,
        type      TEXT NOT NULL CHECK (type IN (${inList(QUESTION_TYPES)})),
        required  INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        options   TEXT CHECK (options IS NULL OR json_valid(options)),
        branching TEXT CHECK (branching IS NULL OR json_valid(branching)),
        UNIQUE (survey_id, position),
        UNIQUE (survey_id, key)
      );
      CREATE TABLE survey_responses (${BASE_COLUMNS},
        survey_id    TEXT NOT NULL REFERENCES surveys(id),
        contact_id   TEXT REFERENCES contacts(id),
        answers      TEXT NOT NULL CHECK (json_valid(answers)),
        completed    INTEGER NOT NULL CHECK (completed IN (0, 1)),
        submitted_at TEXT NOT NULL
      );
      CREATE INDEX idx_survey_responses ON survey_responses(survey_id, submitted_at);
    `)
  },
}

export default migration009

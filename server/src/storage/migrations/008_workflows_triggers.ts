import { EXECUTION_STATUSES, TRIGGER_EVENT_TYPES, WORKFLOW_STATUSES, WORKFLOW_STEP_TYPES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration008: MigrationDefinition = {
  version: 8,
  name: 'workflows_triggers',
  up(db) {
    db.exec(`
      CREATE TABLE workflows (${BASE_COLUMNS},
        name         TEXT NOT NULL,
        description  TEXT,
        status       TEXT NOT NULL CHECK (status IN (${inList(WORKFLOW_STATUSES)})),
        published_at TEXT,
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE workflow_steps (${BASE_COLUMNS},
        workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL CHECK (position >= 1),
        type        TEXT NOT NULL CHECK (type IN (${inList(WORKFLOW_STEP_TYPES)})),
        config      TEXT NOT NULL CHECK (json_valid(config)),
        UNIQUE (workflow_id, position)
      );
      CREATE TABLE event_triggers (${BASE_COLUMNS},
        name        TEXT NOT NULL,
        event_type  TEXT NOT NULL CHECK (event_type IN (${inList(TRIGGER_EVENT_TYPES)})),
        conditions  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(conditions)),
        workflow_id TEXT REFERENCES workflows(id),
        enabled     INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        UNIQUE (workspace_id, name)
      );
      CREATE INDEX idx_triggers_workflow ON event_triggers(workflow_id);
      CREATE TABLE workflow_executions (${BASE_COLUMNS},
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        trigger_id  TEXT REFERENCES event_triggers(id),
        contact_id  TEXT REFERENCES contacts(id),
        status      TEXT NOT NULL CHECK (status IN (${inList(EXECUTION_STATUSES)})),
        started_at  TEXT NOT NULL,
        finished_at TEXT,
        error       TEXT
      );
      CREATE INDEX idx_wf_exec ON workflow_executions(workflow_id, started_at);
      CREATE TABLE trigger_firings (${BASE_COLUMNS},
        trigger_id TEXT NOT NULL REFERENCES event_triggers(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL CHECK (event_type IN (${inList(TRIGGER_EVENT_TYPES)})),
        payload    TEXT NOT NULL CHECK (json_valid(payload)),
        matched    INTEGER NOT NULL CHECK (matched IN (0, 1)),
        simulated  INTEGER NOT NULL CHECK (simulated IN (0, 1)),
        fired_at   TEXT NOT NULL
      );
      CREATE INDEX idx_trigger_firings ON trigger_firings(trigger_id, fired_at);
    `)
  },
}

export default migration008

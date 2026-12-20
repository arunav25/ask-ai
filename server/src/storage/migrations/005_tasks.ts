import { TASK_STATUSES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration005: MigrationDefinition = {
  version: 5,
  name: 'tasks',
  up(db) {
    db.exec(`
      CREATE TABLE tasks (${BASE_COLUMNS},
        title           TEXT NOT NULL,
        lead_id         TEXT REFERENCES leads(id),
        contact_id      TEXT REFERENCES contacts(id),
        owner_id        TEXT REFERENCES users(id),
        due_date        TEXT CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        status          TEXT NOT NULL CHECK (status IN (${inList(TASK_STATUSES)})),
        idempotency_key TEXT,
        UNIQUE (workspace_id, idempotency_key)
      );
      CREATE INDEX idx_tasks_owner ON tasks(owner_id, status);
      CREATE INDEX idx_tasks_lead ON tasks(lead_id);
    `)
  },
}

export default migration005

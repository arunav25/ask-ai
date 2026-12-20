import {
  EXPORT_FORMATS,
  INVITE_STATUSES,
  REPORT_METRIC_IDS,
  SCHEDULE_CADENCES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  USER_ROLES,
} from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const DATE = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"

export const migration014: MigrationDefinition = {
  version: 14,
  name: 'batch_h_admin_reporting',
  up(db) {
    db.exec(`
      ALTER TABLE users ADD COLUMN title TEXT;
      ALTER TABLE users ADD COLUMN phone TEXT;
      ALTER TABLE users ADD COLUMN deactivated_at TEXT;
      ALTER TABLE teams ADD COLUMN manager_id TEXT REFERENCES users(id);
      ALTER TABLE teams ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));

      CREATE TABLE tickets (${BASE_COLUMNS},
        number            TEXT NOT NULL,
        subject           TEXT NOT NULL,
        description       TEXT NOT NULL,
        contact_id        TEXT REFERENCES contacts(id),
        requester_email   TEXT,
        owner_id          TEXT REFERENCES users(id),
        priority          TEXT NOT NULL CHECK (priority IN (${inList(TICKET_PRIORITIES)})),
        status            TEXT NOT NULL CHECK (status IN (${inList(TICKET_STATUSES)})),
        first_response_at TEXT,
        resolved_at       TEXT,
        idempotency_key   TEXT,
        UNIQUE (workspace_id, number),
        UNIQUE (workspace_id, idempotency_key)
      );
      CREATE INDEX idx_tickets_status ON tickets(workspace_id, status);
      CREATE INDEX idx_tickets_owner ON tickets(owner_id, status);
      CREATE INDEX idx_tickets_contact ON tickets(contact_id);
      CREATE TABLE ticket_notes (${BASE_COLUMNS},
        ticket_id TEXT NOT NULL REFERENCES tickets(id),
        author_id TEXT REFERENCES users(id),
        body      TEXT NOT NULL
      );
      CREATE INDEX idx_ticket_notes_ticket ON ticket_notes(ticket_id);
      CREATE TABLE ticket_replies (${BASE_COLUMNS},
        ticket_id       TEXT NOT NULL REFERENCES tickets(id),
        to_email        TEXT NOT NULL,
        body            TEXT NOT NULL,
        status          TEXT NOT NULL CHECK (status = 'simulated'),
        idempotency_key TEXT,
        UNIQUE (workspace_id, ticket_id, idempotency_key)
      );
      CREATE INDEX idx_ticket_replies_ticket ON ticket_replies(ticket_id);
      CREATE TABLE user_invites (${BASE_COLUMNS},
        email           TEXT NOT NULL,
        name            TEXT NOT NULL,
        role            TEXT NOT NULL CHECK (role IN (${inList(USER_ROLES)})),
        status          TEXT NOT NULL CHECK (status IN (${inList(INVITE_STATUSES)})),
        idempotency_key TEXT,
        UNIQUE (workspace_id, email)
      );
      CREATE TABLE audit_events (${BASE_COLUMNS},
        actor_id       TEXT NOT NULL,
        action_id      TEXT NOT NULL,
        entity_type    TEXT NOT NULL,
        entity_id      TEXT NOT NULL,
        target_user_id TEXT,
        request_id     TEXT NOT NULL,
        summary        TEXT NOT NULL CHECK (length(summary) <= 1024)
      );
      CREATE INDEX idx_audit_target ON audit_events(target_user_id, created_at);
      CREATE INDEX idx_audit_actor ON audit_events(actor_id, created_at);
      CREATE TABLE reports (${BASE_COLUMNS},
        name      TEXT NOT NULL,
        metric    TEXT NOT NULL CHECK (metric IN (${inList(REPORT_METRIC_IDS)})),
        filters   TEXT NOT NULL,
        date_from TEXT NOT NULL CHECK (date_from ${DATE}),
        date_to   TEXT NOT NULL CHECK (date_to ${DATE}),
        group_by  TEXT
      );
      CREATE TABLE report_exports (${BASE_COLUMNS},
        report_id       TEXT NOT NULL REFERENCES reports(id),
        format          TEXT NOT NULL CHECK (format IN (${inList(EXPORT_FORMATS)})),
        row_count       INTEGER NOT NULL CHECK (row_count >= 0),
        snapshot        TEXT NOT NULL,
        idempotency_key TEXT,
        UNIQUE (workspace_id, report_id, idempotency_key)
      );
      CREATE TABLE report_schedules (${BASE_COLUMNS},
        report_id       TEXT NOT NULL REFERENCES reports(id),
        cadence         TEXT NOT NULL CHECK (cadence IN (${inList(SCHEDULE_CADENCES)})),
        recipients      TEXT NOT NULL,
        status          TEXT NOT NULL CHECK (status = 'simulated'),
        idempotency_key TEXT,
        UNIQUE (workspace_id, report_id, idempotency_key)
      );
    `)
  },
}

export default migration014

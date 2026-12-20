import { APPOINTMENT_STATUSES, AVAILABILITY_KINDS } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration004: MigrationDefinition = {
  version: 4,
  name: 'scheduling',
  up(db) {
    db.exec(`
      CREATE TABLE appointments (${BASE_COLUMNS},
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        lead_id    TEXT REFERENCES leads(id),
        rep_id     TEXT NOT NULL REFERENCES users(id),
        status     TEXT NOT NULL CHECK (status IN (${inList(APPOINTMENT_STATUSES)})),
        starts_at  TEXT NOT NULL,
        ends_at    TEXT NOT NULL,
        CHECK (ends_at > starts_at)
      );
      CREATE INDEX idx_appt_lead ON appointments(lead_id, status);
      CREATE INDEX idx_appt_rep ON appointments(rep_id, starts_at);
      CREATE TABLE availability (${BASE_COLUMNS},
        user_id   TEXT NOT NULL REFERENCES users(id),
        kind      TEXT NOT NULL CHECK (kind IN (${inList(AVAILABILITY_KINDS)})),
        starts_at TEXT NOT NULL,
        ends_at   TEXT NOT NULL,
        CHECK (ends_at > starts_at)
      );
      CREATE INDEX idx_avail_user ON availability(user_id, kind, starts_at, ends_at);
    `)
  },
}

export default migration004

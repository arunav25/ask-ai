import {
  ATTENDANCE_STATES, ATTENDEE_ROLES, BOOKING_PAGE_STATUSES, CALENDAR_STATUSES, CALENDAR_VISIBILITIES, EVENT_STATUSES, REGISTRATION_STATUSES, RULE_KINDS,
} from '../../domain/scheduling.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const HHMM = "GLOB '[0-2][0-9]:[0-5][0-9]'"

export const migration020: MigrationDefinition = {
  version: 20,
  name: 'scheduling_calendars',
  up(db) {
    db.exec(`
      CREATE TABLE calendars (${BASE_COLUMNS},
        name                   TEXT NOT NULL,
        description            TEXT NOT NULL DEFAULT '',
        timezone               TEXT NOT NULL,
        host_user_id           TEXT NOT NULL REFERENCES users(id),
        duration_minutes       INTEGER NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 5 AND 480),
        buffer_before_minutes  INTEGER NOT NULL DEFAULT 0 CHECK (buffer_before_minutes BETWEEN 0 AND 240),
        buffer_after_minutes   INTEGER NOT NULL DEFAULT 0 CHECK (buffer_after_minutes BETWEEN 0 AND 240),
        min_notice_minutes     INTEGER NOT NULL DEFAULT 0 CHECK (min_notice_minutes BETWEEN 0 AND 43200),
        max_horizon_days       INTEGER NOT NULL DEFAULT 60 CHECK (max_horizon_days BETWEEN 1 AND 365),
        visibility             TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN (${inList(CALENDAR_VISIBILITIES)})),
        status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN (${inList(CALENDAR_STATUSES)})),
        UNIQUE (workspace_id, name)
      );
      CREATE INDEX idx_calendars_host ON calendars(host_user_id);

      ALTER TABLE appointments ADD COLUMN calendar_id TEXT REFERENCES calendars(id);
      ALTER TABLE appointments ADD COLUMN title TEXT NOT NULL DEFAULT '';
      ALTER TABLE appointments ADD COLUMN location TEXT NOT NULL DEFAULT '';
      ALTER TABLE appointments ADD COLUMN notes TEXT NOT NULL DEFAULT '';
      ALTER TABLE appointments ADD COLUMN cancelled_reason TEXT;
      ALTER TABLE appointments ADD COLUMN completed_at TEXT;
      CREATE INDEX idx_appt_calendar ON appointments(calendar_id, starts_at);

      CREATE TABLE appointment_attendees (${BASE_COLUMNS},
        appointment_id TEXT NOT NULL REFERENCES appointments(id),
        contact_id     TEXT NOT NULL REFERENCES contacts(id),
        role           TEXT NOT NULL CHECK (role IN (${inList(ATTENDEE_ROLES)})),
        attendance     TEXT NOT NULL DEFAULT 'invited' CHECK (attendance IN (${inList(ATTENDANCE_STATES)})),
        UNIQUE (appointment_id, contact_id)
      );
      CREATE INDEX idx_appt_attendee_contact ON appointment_attendees(contact_id);

      CREATE TABLE availability_rules (${BASE_COLUMNS},
        calendar_id TEXT NOT NULL REFERENCES calendars(id),
        weekday     INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
        start_time  TEXT NOT NULL CHECK (start_time ${HHMM}),
        end_time    TEXT NOT NULL CHECK (end_time ${HHMM}),
        CHECK (start_time < end_time),
        UNIQUE (calendar_id, weekday, start_time)
      );

      CREATE TABLE calendar_time_rules (${BASE_COLUMNS},
        calendar_id TEXT NOT NULL REFERENCES calendars(id),
        kind        TEXT NOT NULL CHECK (kind IN (${inList(RULE_KINDS)})),
        starts_at   TEXT NOT NULL,
        ends_at     TEXT NOT NULL,
        note        TEXT NOT NULL DEFAULT '',
        CHECK (ends_at > starts_at)
      );
      CREATE INDEX idx_cal_time_rules ON calendar_time_rules(calendar_id, kind, starts_at);

      CREATE TABLE booking_pages (${BASE_COLUMNS},
        slug                 TEXT NOT NULL,
        title                TEXT NOT NULL,
        body                 TEXT NOT NULL DEFAULT '',
        calendar_id          TEXT REFERENCES calendars(id),
        intake_fields_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(intake_fields_json)),
        confirmation_message TEXT NOT NULL DEFAULT '',
        redirect_url         TEXT,
        status               TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (${inList(BOOKING_PAGE_STATUSES)})),
        published_at         TEXT,
        UNIQUE (workspace_id, slug)
      );
      CREATE INDEX idx_booking_pages_calendar ON booking_pages(calendar_id);

      CREATE TABLE events (${BASE_COLUMNS},
        title             TEXT NOT NULL,
        description       TEXT NOT NULL DEFAULT '',
        starts_at         TEXT NOT NULL,
        ends_at           TEXT NOT NULL,
        location          TEXT NOT NULL DEFAULT '',
        capacity          INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 10000),
        status            TEXT NOT NULL CHECK (status IN (${inList(EVENT_STATUSES)})),
        organizer_user_id TEXT NOT NULL REFERENCES users(id),
        CHECK (ends_at > starts_at)
      );
      CREATE INDEX idx_events_status ON events(status, starts_at);

      CREATE TABLE event_registrations (${BASE_COLUMNS},
        event_id          TEXT NOT NULL REFERENCES events(id),
        contact_id        TEXT NOT NULL REFERENCES contacts(id),
        status            TEXT NOT NULL CHECK (status IN (${inList(REGISTRATION_STATUSES)})),
        waitlist_position INTEGER,
        registered_at     TEXT NOT NULL,
        checked_in_at     TEXT,
        CHECK ((status = 'waitlisted') = (waitlist_position IS NOT NULL)),
        UNIQUE (event_id, contact_id)
      );
      CREATE INDEX idx_event_reg ON event_registrations(event_id, status, waitlist_position);
    `)
  },
}

export default migration020

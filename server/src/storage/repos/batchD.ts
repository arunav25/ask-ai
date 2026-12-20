import type * as S from '../../domain/scheduling.js'
import type { BaseRow } from '../../domain/types.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'

const SPECS = {
  calendars: {
    table: 'calendars',
    columns: ['name', 'description', 'timezone', 'hostUserId', 'durationMinutes', 'bufferBeforeMinutes', 'bufferAfterMinutes', 'minNoticeMinutes', 'maxHorizonDays', 'visibility', 'status'],
  },
  appointmentAttendees: { table: 'appointment_attendees', columns: ['appointmentId', 'contactId', 'role', 'attendance'] },
  availabilityRules: { table: 'availability_rules', columns: ['calendarId', 'weekday', 'startTime', 'endTime'] },
  calendarTimeRules: { table: 'calendar_time_rules', columns: ['calendarId', 'kind', 'startsAt', 'endsAt', 'note'] },
  bookingPages: {
    table: 'booking_pages',
    columns: ['slug', 'title', 'body', 'calendarId', 'intakeFieldsJson', 'confirmationMessage', 'redirectUrl', 'status', 'publishedAt'],
  },
  events: { table: 'events', columns: ['title', 'description', 'startsAt', 'endsAt', 'location', 'capacity', 'status', 'organizerUserId'] },
  eventRegistrations: { table: 'event_registrations', columns: ['eventId', 'contactId', 'status', 'waitlistPosition', 'registeredAt', 'checkedInAt'] },
} satisfies Record<string, TableSpec>

export interface BatchDRepos {
  calendars: EntityRepo<S.Calendar>
  appointmentAttendees: EntityRepo<S.AppointmentAttendee>
  availabilityRules: EntityRepo<S.AvailabilityRule>
  calendarTimeRules: EntityRepo<S.CalendarTimeRule>
  bookingPages: EntityRepo<S.BookingPage>
  events: EntityRepo<S.SchedEvent>
  eventRegistrations: EntityRepo<S.EventRegistration>
  /** Hard delete of one child row by id, scoped to the workspace. Returns whether a row was removed. */
  deleteRow(table: 'appointment_attendees' | 'availability_rules' | 'calendar_time_rules', id: string): boolean
}

export function createBatchDRepos(db: Db, clock: Clock, ids: IdGenerator, ws: string): BatchDRepos {
  const make = <R extends BaseRow>(spec: TableSpec): EntityRepo<R> => createEntityRepo<R>(db, clock, ids, ws, spec)
  return {
    calendars: make(SPECS.calendars),
    appointmentAttendees: make(SPECS.appointmentAttendees),
    availabilityRules: make(SPECS.availabilityRules),
    calendarTimeRules: make(SPECS.calendarTimeRules),
    bookingPages: make(SPECS.bookingPages),
    events: make(SPECS.events),
    eventRegistrations: make(SPECS.eventRegistrations),
    deleteRow: (table, id) => {
      const t = { appointment_attendees: 'appointment_attendees', availability_rules: 'availability_rules', calendar_time_rules: 'calendar_time_rules' }[table]
      return db.run(`DELETE FROM ${t} WHERE id = ? AND workspace_id = ?`, id, ws).changes > 0
    },
  }
}

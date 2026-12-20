import type { BaseRow } from './types.js'

// ---- Enums: one source for zod schemas and migration CHECK lists ----
export const CALENDAR_STATUSES = ['active', 'archived'] as const
export const CALENDAR_VISIBILITIES = ['private', 'team', 'public'] as const
export const ATTENDEE_ROLES = ['host', 'guest'] as const
export const ATTENDANCE_STATES = ['invited', 'attended', 'no_show'] as const
/** `open` is a date-specific availability window. `block` is a time block. */
export const RULE_KINDS = ['open', 'block'] as const
export const BOOKING_PAGE_STATUSES = ['draft', 'published', 'unpublished'] as const
export const EVENT_STATUSES = ['draft', 'scheduled', 'cancelled', 'completed'] as const
export const REGISTRATION_STATUSES = ['registered', 'waitlisted', 'cancelled', 'checked_in'] as const
export const INTAKE_FIELD_TYPES = ['text', 'email', 'phone', 'select', 'checkbox'] as const

export type CalendarStatus = (typeof CALENDAR_STATUSES)[number]
export type CalendarVisibility = (typeof CALENDAR_VISIBILITIES)[number]
export type AttendeeRole = (typeof ATTENDEE_ROLES)[number]
export type AttendanceState = (typeof ATTENDANCE_STATES)[number]
export type RuleKind = (typeof RULE_KINDS)[number]
export type BookingPageStatus = (typeof BOOKING_PAGE_STATUSES)[number]
export type EventStatus = (typeof EVENT_STATUSES)[number]
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number]
export type IntakeFieldType = (typeof INTAKE_FIELD_TYPES)[number]

export const SCHED_LIMITS = {
  title: 120, description: 2000, notes: 1000, body: 4000, message: 500, location: 200, reason: 300, note: 200,
  intakeFields: 20, slotWindowDays: 31, maxSlots: 200, maxWeeklyWindows: 28, maxAttendees: 20, affectedListed: 20,
  durationMin: 5, durationMax: 480, bufferMax: 240, capacityMax: 10_000, noticeMaxMinutes: 43_200, horizonMaxDays: 365,
  searchIds: 200,
} as const

// ---- Rows ----
export interface Calendar extends BaseRow {
  name: string; description: string; timezone: string; hostUserId: string
  durationMinutes: number; bufferBeforeMinutes: number; bufferAfterMinutes: number
  minNoticeMinutes: number; maxHorizonDays: number
  visibility: CalendarVisibility; status: CalendarStatus
}
export interface AppointmentAttendee extends BaseRow { appointmentId: string; contactId: string; role: AttendeeRole; attendance: AttendanceState }
/** Weekly working window. weekday 0 = Sunday .. 6. Times are local wall times `HH:MM`. */
export interface AvailabilityRule extends BaseRow { calendarId: string; weekday: number; startTime: string; endTime: string }
export interface CalendarTimeRule extends BaseRow { calendarId: string; kind: RuleKind; startsAt: string; endsAt: string; note: string }
export interface BookingPage extends BaseRow {
  slug: string; title: string; body: string; calendarId: string | null; intakeFieldsJson: string
  confirmationMessage: string; redirectUrl: string | null; status: BookingPageStatus; publishedAt: string | null
}
export interface SchedEvent extends BaseRow {
  title: string; description: string; startsAt: string; endsAt: string; location: string; capacity: number
  status: EventStatus; organizerUserId: string
}
export interface EventRegistration extends BaseRow {
  eventId: string; contactId: string; status: RegistrationStatus; waitlistPosition: number | null; registeredAt: string; checkedInAt: string | null
}
export interface IntakeField { key: string; label: string; type: IntakeFieldType; required: boolean; options?: string[] }

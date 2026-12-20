import { type Interval, type LocalDate, addDays, dayBounds, formatDate, localDateOf, weekBounds } from './policy.js'

/** Date facts for the planner, all in the workspace timezone. Intervals are half-open [start, end). */
export interface WorkspaceDates {
  tz: string
  today: string
  weekday: string
  tomorrow: string
  thisWeek: Interval
  lastWeek: Interval
  /** Local dates of last week. `to` is exclusive. */
  lastWeekLocal: { from: string; to: string }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function workspaceDates(now: Date, tz: string): WorkspaceDates {
  const today: LocalDate = localDateOf(now, tz)
  const lastWeek = weekBounds(now, tz, -1)
  const thisWeek = weekBounds(now, tz, 0)
  return {
    tz,
    today: formatDate(today),
    weekday: WEEKDAYS[new Date(Date.UTC(today.y, today.m - 1, today.d)).getUTCDay()] as string,
    tomorrow: formatDate(addDays(today, 1)),
    thisWeek,
    lastWeek,
    lastWeekLocal: { from: formatDate(localDateOf(new Date(lastWeek.start), tz)), to: formatDate(localDateOf(new Date(thisWeek.start), tz)) },
  }
}

/** Local date of the day after the given local date. */
export const nextLocalDay = (date: string, tz: string): Interval => dayBounds(addDays(parseLocal(date), 1), tz)
const parseLocal = (s: string): LocalDate => {
  const [y, m, d] = s.split('-').map(Number)
  return { y: y as number, m: m as number, d: d as number }
}

/** Compact text for the planner. A few lines, no lead data. */
export function renderDates(d: WorkspaceDates): string {
  return [
    `weekday: ${d.weekday}; tz: ${d.tz}`,
    `dates: tomorrow=${d.tomorrow}; thisWeek=${d.thisWeek.start}..${d.thisWeek.end}; lastWeek=${d.lastWeek.start}..${d.lastWeek.end} (end exclusive, Monday start)`,
  ].join('\n')
}

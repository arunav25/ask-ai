import { describe, expect, it } from 'vitest'
import { daysOverdue, formatDate, isMoreThanDaysOverdue, localDateOf, pickRep, startOfLocalDay, weekBounds, parseDate } from '../src/domain/policy.js'

const NY = 'America/New_York'

describe('week bounds (Monday start, half open, workspace timezone)', () => {
  it('uses the local date, not the UTC date', () => {
    // Monday 2026-01-05 04:00 local is still Monday in New York and in UTC.
    expect(weekBounds(new Date('2026-01-05T09:00:00Z'), NY)).toEqual({ start: '2026-01-05T05:00:00.000Z', end: '2026-01-12T05:00:00.000Z' })
    // Sunday 23:30 local is already Monday in UTC but still last week locally.
    expect(weekBounds(new Date('2026-01-05T04:30:00Z'), NY).start).toBe('2025-12-29T05:00:00.000Z')
  })
  it('gives last week as offset -1', () => {
    expect(weekBounds(new Date('2026-01-05T09:00:00Z'), NY, -1)).toEqual({ start: '2025-12-29T05:00:00.000Z', end: '2026-01-05T05:00:00.000Z' })
  })
  it('survives spring forward (2026-03-08)', () => {
    expect(weekBounds(new Date('2026-03-04T12:00:00Z'), NY)).toEqual({ start: '2026-03-02T05:00:00.000Z', end: '2026-03-09T04:00:00.000Z' })
    expect(weekBounds(new Date('2026-03-10T12:00:00Z'), NY).start).toBe('2026-03-09T04:00:00.000Z')
  })
  it('survives fall back (2026-11-01)', () => {
    expect(weekBounds(new Date('2026-11-02T12:00:00Z'), NY).start).toBe('2026-11-02T05:00:00.000Z')
    expect(weekBounds(new Date('2026-10-28T12:00:00Z'), NY)).toEqual({ start: '2026-10-26T04:00:00.000Z', end: '2026-11-02T05:00:00.000Z' })
  })
  it('finds local midnight', () => {
    expect(startOfLocalDay(parseDate('2026-07-01'), NY).toISOString()).toBe('2026-07-01T04:00:00.000Z')
    expect(formatDate(localDateOf(new Date('2026-01-01T02:00:00Z'), NY))).toBe('2025-12-31')
  })
})

describe('days overdue', () => {
  const now = new Date('2026-01-05T09:00:00Z')
  it('counts whole local days', () => {
    expect(daysOverdue('2025-12-22', now, NY)).toBe(14)
    expect(daysOverdue('2025-12-21', now, NY)).toBe(15)
    expect(daysOverdue('2025-12-20', now, NY)).toBe(16)
    expect(daysOverdue('2026-01-06', now, NY)).toBe(-1)
  })
  it('15 days is not more than 15, 16 is', () => {
    expect(isMoreThanDaysOverdue('2025-12-21', now, NY)).toBe(false)
    expect(isMoreThanDaysOverdue('2025-12-20', now, NY)).toBe(true)
  })
})

describe('pickRep', () => {
  const c = (userId: string, openTasks: number, over: { active?: boolean; unavailable?: boolean } = {}) => ({ userId, openTasks, active: true, unavailable: false, ...over })
  it('breaks ties by user id', () => {
    expect(pickRep([c('b', 1), c('a', 1)], new Map())).toBe('a')
  })
  it('counts work assigned in this run', () => {
    expect(pickRep([c('a', 1), c('b', 1)], new Map([['a', 1]]))).toBe('b')
  })
  it('skips inactive, unavailable and overloaded reps; null when none', () => {
    expect(pickRep([c('a', 0, { active: false }), c('b', 0, { unavailable: true }), c('c', 5)], new Map())).toBeNull()
  })
})

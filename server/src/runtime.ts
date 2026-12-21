import { randomUUID } from 'node:crypto'

export interface Clock {
  now(): Date
}
export interface IdGenerator {
  next(): string
}

export const systemClock: Clock = { now: () => new Date() }
export const uuidGenerator: IdGenerator = { next: () => randomUUID() }

export function fixedClock(iso: string): Clock {
  return { now: () => new Date(iso) }
}

export function sequentialIds(prefix: string): IdGenerator {
  let n = 0
  return { next: () => `${prefix}-${String(++n).padStart(3, '0')}` }
}

/**
 * A clock that starts at `anchorIso` and then runs with real time.
 * The seed data is dated around one anchor, so "last week" and "15 days overdue" match it,
 * and conversations still get increasing timestamps.
 */
export function offsetClock(anchorIso: string, realNow: () => number = Date.now): Clock {
  const anchor = Date.parse(anchorIso)
  if (Number.isNaN(anchor)) throw new Error(`invalid anchor date: ${anchorIso}`)
  const startedAt = realNow()
  return { now: () => new Date(anchor + Math.max(0, realNow() - startedAt)) }
}

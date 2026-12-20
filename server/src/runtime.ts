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

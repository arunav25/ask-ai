import { describe, expect, it } from 'vitest'
import { CheckConstraintError, ForeignKeyError, NotFoundError, UniqueConstraintError, VersionConflictError } from '../src/domain/errors.js'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { createRepos } from '../src/storage/repos/index.js'
import { stateHash } from '../src/storage/stateHash.js'
import { seededDb } from './helpers.js'

const clockAt = (iso: string) => fixedClock(iso)
function repos(iso = '2026-02-01T00:00:00.000Z') {
  const s = seededDb()
  return { ...s, r: createRepos(s.db, clockAt(iso), sequentialIds('new')) }
}

describe('versioned update', () => {
  it('increments version and stamps updated_at from the clock', () => {
    const { r } = repos()
    const before = r.contacts.getOrThrow('contact-unique-omar')
    const after = r.contacts.update(before.id, before.version, { phone: '+1-555-0199' })
    expect(after.version).toBe(before.version + 1)
    expect(after.updatedAt).toBe('2026-02-01T00:00:00.000Z')
    expect(after.createdAt).toBe(before.createdAt)
    expect(after.phone).toBe('+1-555-0199')
  })

  it('rejects a stale version and changes nothing', () => {
    const { r, db } = repos()
    r.contacts.update('contact-unique-omar', 1, { phone: '+1-555-0198' })
    const hash = stateHash(db)
    expect(() => r.contacts.update('contact-unique-omar', 1, { phone: '+1-555-0197' })).toThrow(VersionConflictError)
    expect(stateHash(db)).toBe(hash)
  })

  it('reports an unknown id as not found', () => {
    const { r } = repos()
    expect(() => r.contacts.update('nope', 1, { phone: 'x' })).toThrow(NotFoundError)
    expect(() => r.contacts.getOrThrow('nope')).toThrow(NotFoundError)
  })

  it('lets exactly one of two concurrent connections win', () => {
    const { r, dir } = repos()
    const other = createRepos(openDb(dir), clockAt('2026-02-02T00:00:00.000Z'), sequentialIds('o'))
    const a = r.contacts.getOrThrow('contact-sarah-chen')
    const b = other.contacts.getOrThrow('contact-sarah-chen')
    expect(a.version).toBe(b.version)
    const results = [
      () => r.contacts.update(a.id, a.version, { phone: '+1-555-0150' }),
      () => other.contacts.update(b.id, b.version, { phone: '+1-555-0151' }),
    ].map((f) => {
      try {
        f()
        return 'ok'
      } catch (e) {
        return e instanceof VersionConflictError ? 'conflict' : 'other'
      }
    })
    expect(results).toEqual(['ok', 'conflict'])
    expect(r.contacts.getOrThrow(a.id).phone).toBe('+1-555-0150')
  })

  it('refuses unknown or immutable columns', () => {
    const { r } = repos()
    expect(() => r.contacts.list({ where: { bogus: 1 } as never })).toThrow(TypeError)
    expect(() => r.contacts.update('contact-unique-omar', 1, { version: 9 } as never)).toThrow(TypeError)
  })
})

describe('constraints', () => {
  it('rejects a bad foreign key', () => {
    const { r } = repos()
    expect(() => r.leads.insert({ contactId: 'missing', campaignId: null, status: 'new', ownerId: null, source: null })).toThrow(ForeignKeyError)
  })
  it('rejects a duplicate idempotency key and exposes the original', () => {
    const { r } = repos()
    const t = { title: 't', leadId: null, contactId: null, ownerId: null, dueDate: null, status: 'open' as const, idempotencyKey: 'prior-run-1:lead-j4-never-1' }
    expect(() => r.tasks.insert(t)).toThrow(UniqueConstraintError)
    expect(r.tasks.findByIdempotencyKey('prior-run-1:lead-j4-never-1')?.id).toBe('task-prior-1')
  })
  it('rejects an invalid enum and a bad date', () => {
    const { r } = repos()
    expect(() => r.leads.insert({ contactId: 'contact-unique-omar', campaignId: null, status: 'bogus' as never, ownerId: null, source: null })).toThrow(CheckConstraintError)
    expect(() => r.tasks.insert({ title: 't', leadId: null, contactId: null, ownerId: null, dueDate: 'tomorrow', status: 'open', idempotencyKey: null })).toThrow(CheckConstraintError)
  })
  it('rolls back all writes of a failing transaction', () => {
    const { r, db } = repos()
    const hash = stateHash(db)
    expect(() =>
      r.transaction(() => {
        r.contacts.update('contact-unique-omar', 1, { phone: '+1-555-0140' })
        r.tasks.insert({ title: 'x', leadId: 'missing', contactId: null, ownerId: null, dueDate: null, status: 'open', idempotencyKey: null })
      }),
    ).toThrow(ForeignKeyError)
    expect(stateHash(db)).toBe(hash)
  })
  it('keeps booleans and ordering', () => {
    const { r } = repos()
    expect(r.users.getOrThrow('u-rep-dev').active).toBe(false)
    expect(r.contacts.findByName('sarah').map((c) => c.id)).toEqual(['contact-sarah-chen', 'contact-sarah-okafor'])
  })
})

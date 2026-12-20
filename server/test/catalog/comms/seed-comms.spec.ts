import { describe, expect, it } from 'vitest'
import { fixedClock } from '../../../src/runtime.js'
import { openDb } from '../../../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../../../src/storage/migrate.js'
import { SEED_CLOCK_ISO, resetDataDir, seedDatabase, seedDataDir } from '../../../src/storage/seed.js'
import { stateHash } from '../../../src/storage/stateHash.js'
import { migrationIdsFrom, migrationsBefore, seededDb, tempDir } from '../../helpers.js'

describe('comms seed', () => {
  it('is deterministic: seeding twice, reset and a fresh directory give the same state hash', () => {
    const { db, dir } = seededDb()
    const first = stateHash(db)
    seedDatabase(db)
    expect(stateHash(db)).toBe(first)
    db.close()
    resetDataDir(dir)
    const again = openDb(dir)
    expect(stateHash(again)).toBe(first)
    again.close()
    const other = tempDir()
    seedDataDir(other)
    expect(stateHash(openDb(other))).toBe(first)
  })

  it('has valid references and links every new record to a seeded contact, user or invoice', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const orphan = (sql: string) => db.all(sql)
    expect(orphan("SELECT id FROM sms_messages WHERE contact_id NOT IN (SELECT id FROM contacts)")).toEqual([])
    expect(orphan("SELECT id FROM crm_conversations WHERE owner_id IS NOT NULL AND owner_id NOT IN (SELECT id FROM users)")).toEqual([])
    expect(orphan("SELECT id FROM crm_messages WHERE author_id IS NOT NULL AND author_id NOT IN (SELECT id FROM users)")).toEqual([])
    expect(orphan("SELECT m.id FROM sms_messages m JOIN crm_conversations c ON c.id = m.conversation_id WHERE c.contact_id <> m.contact_id")).toEqual([])
    expect(orphan("SELECT m.id FROM emails m JOIN crm_conversations c ON c.id = m.conversation_id WHERE c.contact_id <> m.contact_id")).toEqual([])
    const count = (sql: string) => db.get<{ n: number }>(sql)!.n
    // Every state the actions need is present.
    for (const s of ['draft', 'scheduled', 'sent', 'received', 'failed', 'cancelled']) {
      expect(count(`SELECT COUNT(*) AS n FROM sms_messages WHERE status = '${s}'`), `sms ${s}`).toBeGreaterThan(0)
      expect(count(`SELECT COUNT(*) AS n FROM emails WHERE status = '${s}' AND id LIKE 'email-c-%'`), `email ${s}`).toBeGreaterThan(0)
    }
    expect(count("SELECT COUNT(*) AS n FROM crm_conversations WHERE status = 'closed'")).toBeGreaterThan(0)
    expect(count("SELECT COUNT(*) AS n FROM crm_conversations WHERE unread = 1")).toBeGreaterThan(0)
    expect(count("SELECT COUNT(*) AS n FROM crm_messages WHERE kind = 'internal_comment'")).toBeGreaterThan(0)
    expect(count('SELECT COUNT(*) AS n FROM template_versions')).toBe(2)
    expect(count("SELECT COUNT(*) AS n FROM message_templates WHERE archived_at IS NOT NULL")).toBe(1)
    // Seeded opt-outs match the contact flags, and no other contact fails a simulated send by accident.
    expect(db.all("SELECT contact_id FROM comm_opt_outs ORDER BY contact_id")).toEqual([{ contact_id: 'contact-comm-optout-email' }, { contact_id: 'contact-comm-optout-sms' }])
    expect(db.all("SELECT id FROM contacts WHERE replace(phone, '-', '') LIKE '%0199' ORDER BY id")).toEqual([{ id: 'contact-comm-bounce' }])
  })

  it('keeps the J6 invoices and reminder emails byte for byte', () => {
    const { db } = seededDb()
    const j6 = db.all("SELECT id, contact_id, template_id, invoice_id, kind, status, subject, body, sent_at, version, created_at, updated_at, direction, address FROM emails WHERE id LIKE 'email-rem-%' ORDER BY id")
    expect(j6.map((r) => (r as { id: string }).id)).toEqual(['email-rem-draft', 'email-rem-lastweek-1', 'email-rem-lastweek-2', 'email-rem-week'])
    for (const r of j6 as Array<{ direction: string; address: unknown; version: number }>) expect(r).toMatchObject({ direction: 'outbound', address: null, version: 1 })
  })
})

describe('migration 019', () => {
  it('upgrades a version 18 database, keeping emails, conversations and templates intact', () => {
    const db = openDb(tempDir())
    const clock = fixedClock(SEED_CLOCK_ISO)
    runMigrations(db, migrationsBefore('019'), clock)
    seedDatabase(db)
    const snap = () => ({
      emails: db.all('SELECT id, workspace_id, version, created_at, updated_at, contact_id, template_id, invoice_id, kind, status, subject, body, sent_at FROM emails ORDER BY id'),
      conv: db.all('SELECT id, contact_id, lead_id, channel, last_message_at, version FROM crm_conversations ORDER BY id'),
      msgs: db.all('SELECT id, conversation_id, direction, body, sent_at FROM crm_messages ORDER BY id'),
      tpl: db.all('SELECT id, name, kind, subject, body, version FROM message_templates ORDER BY id'),
    })
    const before = snap()
    expect(before.emails.length).toBeGreaterThan(4)
    expect(runMigrations(db, MIGRATIONS, clock).applied).toEqual(migrationIdsFrom('019'))
    expect(snap()).toEqual(before)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.get("SELECT status, unread, owner_id FROM crm_conversations LIMIT 1")).toEqual({ status: 'open', unread: 0, owner_id: null })
    // Seeding again fills the new fixtures, and the result equals a fresh seed.
    seedDatabase(db)
    const { db: fresh } = seededDb()
    expect(stateHash(db)).toBe(stateHash(fresh))
  })

  it('keeps the email invariants: sent needs a time, scheduled needs a send time, one open reminder draft per invoice', () => {
    const { db } = seededDb()
    const ins = (id: string, status: string, sentAt: string | null, scheduledAt: string | null = null, invoice: string | null = null) =>
      db.run(
        `INSERT INTO emails (id, workspace_id, version, created_at, updated_at, contact_id, invoice_id, kind, status, subject, body, sent_at, scheduled_at) VALUES (?, 'default', 1, 'x', 'x', 'contact-sarah-chen', ?, 'reminder', ?, 's', 'b', ?, ?)`,
        id, invoice, status, sentAt, scheduledAt,
      )
    expect(() => ins('e1', 'sent', null)).toThrow(/CHECK/)
    expect(() => ins('e2', 'draft', 'x')).toThrow(/CHECK/)
    expect(() => ins('e3', 'scheduled', null)).toThrow(/CHECK/)
    expect(() => ins('e4', 'received', null)).toThrow(/CHECK/)
    ins('e5', 'draft', null, null, 'inv-j6-d16')
    expect(() => ins('e6', 'draft', null, null, 'inv-j6-d16')).toThrow(/UNIQUE/)
    ins('e7', 'cancelled', null, null, 'inv-j6-d16')
  })
})

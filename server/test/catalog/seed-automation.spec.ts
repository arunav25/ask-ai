import { describe, expect, it } from 'vitest'
import { fixedClock } from '../../src/runtime.js'
import { openDb } from '../../src/storage/db.js'
import { AUTOMATION_FIXTURE_IDS, seedAutomation } from '../../src/storage/fixtures/automation.js'
import { MIGRATIONS, runMigrations } from '../../src/storage/migrate.js'
import { resetDataDir, seedDataDir, SEED_CLOCK_ISO } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { seededDb, tempDir } from '../helpers.js'

const hashOf = (dir: string): string => {
  const db = openDb(dir)
  try {
    return stateHash(db)
  } finally {
    db.close()
  }
}

describe('automation seed', () => {
  it('seeding twice, fresh seeds and reset all give the same state hash', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    seedDataDir(b)
    const first = hashOf(a)
    expect(hashOf(b)).toBe(first)
    seedDataDir(a)
    expect(hashOf(a)).toBe(first)
    resetDataDir(a)
    expect(hashOf(a)).toBe(first)
  })

  it('has no dangling foreign keys and links to existing contacts, users and templates', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const n = (sql: string) => db.get<{ n: number }>(sql)?.n
    expect(n('SELECT COUNT(*) AS n FROM campaign_audience_members a JOIN contacts c ON c.id = a.contact_id')).toBe(8)
    expect(n('SELECT COUNT(*) AS n FROM campaign_steps s JOIN message_templates t ON t.id = s.template_id')).toBe(3)
    expect(n('SELECT COUNT(*) AS n FROM event_triggers t JOIN workflows w ON w.id = t.workflow_id')).toBe(1)
    expect(n('SELECT COUNT(*) AS n FROM form_submissions s JOIN contacts c ON c.id = s.contact_id')).toBe(2)
    expect(n('SELECT COUNT(*) AS n FROM survey_responses s JOIN contacts c ON c.id = s.contact_id')).toBe(3)
  })

  it('seedAutomation is idempotent on its own', () => {
    const { db } = seededDb()
    const before = stateHash(db)
    seedAutomation(db)
    expect(stateHash(db)).toBe(before)
  })

  it('the three attribution campaigns still drive leads and are marked active', () => {
    const { db } = seededDb()
    const rows = db.all<{ id: string; status: string; external_campaign_id: string }>("SELECT id, status, external_campaign_id FROM campaigns WHERE id IN ('camp-fb-spring','camp-google-brand','camp-newsletter') ORDER BY id")
    expect(rows).toEqual([
      { id: 'camp-fb-spring', status: 'active', external_campaign_id: 'FB-2026-SPRING' },
      { id: 'camp-google-brand', status: 'active', external_campaign_id: 'GG-2026-BRAND' },
      { id: 'camp-newsletter', status: 'active', external_campaign_id: 'NL-2026-JAN' },
    ])
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = 'camp-fb-spring'")?.n).toBeGreaterThan(0)
  })

  it('exposes stable ids for the documented fixtures', () => {
    const { db } = seededDb()
    for (const id of Object.values(AUTOMATION_FIXTURE_IDS.campaigns)) expect(db.get('SELECT 1 FROM campaigns WHERE id = ?', id)).toBeTruthy()
    for (const id of Object.values(AUTOMATION_FIXTURE_IDS.surveys)) expect(db.get('SELECT 1 FROM surveys WHERE id = ?', id)).toBeTruthy()
  })

  it('upgrades a version 6 database: old campaigns stay valid, and the new fixtures arrive', () => {
    const dir = tempDir()
    const db = openDb(dir)
    const clock = fixedClock(SEED_CLOCK_ISO)
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 6), clock)
    seedDomainV6(db)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(runMigrations(db, undefined, clock).applied).toEqual(MIGRATIONS.filter((m) => m.version > 6).map((m) => m.version))
    expect(db.get('SELECT status, launched_at FROM campaigns WHERE id = ?', 'camp-old')).toEqual({ status: 'active', launched_at: SEED_CLOCK_ISO })
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM leads WHERE campaign_id = 'camp-old'")?.n).toBe(1)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    db.close()
  })

  it('campaign performance and trigger history queries use their indexes', () => {
    const { db } = seededDb()
    const plan = (sql: string) => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail).join(' ')
    expect(plan("SELECT type, COUNT(*) FROM campaign_events WHERE workspace_id = 'default' AND campaign_id = 'x' GROUP BY type")).toMatch(/idx_camp_events/)
    expect(plan("SELECT * FROM trigger_firings WHERE trigger_id = 'x' ORDER BY fired_at DESC")).toMatch(/idx_trigger_firings/)
    expect(plan("SELECT * FROM form_submissions WHERE form_id = 'x' ORDER BY submitted_at DESC")).toMatch(/idx_form_submissions/)
  })
})

function seedDomainV6(db: ReturnType<typeof openDb>): void {
  const t = SEED_CLOCK_ISO
  db.run("INSERT INTO workspace_settings (id, timezone, week_start, reminder_template_id, version, created_at, updated_at) VALUES ('default','UTC','monday',NULL,1,?,?)", t, t)
  db.run("INSERT INTO campaigns (id, workspace_id, version, created_at, updated_at, name, channel, external_campaign_id) VALUES ('camp-old','default',1,?,?,'Old','email','OLD-1')", t, t)
  db.run("INSERT INTO contacts (id, workspace_id, version, created_at, updated_at, first_name, last_name, marketing_opt_in, archived) VALUES ('c1','default',1,?,?,'A','B',1,0)", t, t)
  db.run("INSERT INTO leads (id, workspace_id, version, created_at, updated_at, contact_id, campaign_id, status) VALUES ('l1','default',1,?,?,'c1','camp-old','new')", t, t)
}

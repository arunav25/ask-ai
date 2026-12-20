import type { Clock } from '../runtime.js'
import { systemClock } from '../runtime.js'
import type { Db } from './db.js'
import { migration001 } from './migrations/001_init.js'
import { migration002 } from './migrations/002_core.js'
import { migration003 } from './migrations/003_comms_finance.js'
import { migration004 } from './migrations/004_scheduling.js'
import { migration005 } from './migrations/005_tasks.js'
import { migration006 } from './migrations/006_llm_ledger.js'
import { migration007 } from './migrations/007_campaigns.js'
import { migration008 } from './migrations/008_workflows_triggers.js'
import { migration009 } from './migrations/009_forms_surveys.js'
import { migration010 } from './migrations/010_commerce.js'
import { migration011 } from './migrations/011_people_activity.js'
import { migration012 } from './migrations/012_sales_pipeline.js'
import { migration013 } from './migrations/013_notes_tags_lists_fields.js'
import { migration014 } from './migrations/014_batch_h.js'
import { migration015 } from './migrations/015_learning_community.js'
import { migration016 } from './migrations/016_websites_content.js'
import { migration017 } from './migrations/017_agent.js'
import { migration018 } from './migrations/018_confirmations.js'
import { migration019 } from './migrations/019_comms.js'
import { migration020 } from './migrations/020_scheduling_calendars.js'
import { migration021 } from './migrations/021_chat_ui.js'

export interface Migration {
  version: number
  name: string
  up(db: Db): void
}

export const MIGRATIONS: Migration[] = [migration001, migration002, migration003, migration004, migration005, migration006, migration007, migration008, migration009, migration010, migration011, migration012, migration013, migration014, migration015, migration016, migration017, migration018, migration019, migration020, migration021]

/** Forward-only. Each migration runs in its own transaction. Refuses a database from a newer build. */
export function runMigrations(
  db: Db,
  migrations: Migration[] = MIGRATIONS,
  clock: Clock = systemClock,
): { applied: number[] } {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
  )
  const current = db.get<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations')?.v ?? 0
  const known = Math.max(0, ...migrations.map((m) => m.version))
  if (current > known) {
    throw new Error(
      `database schema version ${current} is newer than this build supports (${known}); refusing to start (downgrade)`,
    )
  }
  const applied: number[] = []
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (m.version <= current) continue
    db.transaction(() => {
      m.up(db)
      db.run(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        m.version,
        m.name,
        clock.now().toISOString(),
      )
    })
    applied.push(m.version)
  }
  return { applied }
}

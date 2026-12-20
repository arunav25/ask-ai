
import type { FaultPlan } from '../../../src/agent/recovery/faults.js'
import type { Config } from '../../../src/config.js'
import { buildApp } from '../../../src/app.js'
import { Writable } from 'node:stream'
import { openDb } from '../../../src/storage/db.js'
import { runMigrations } from '../../../src/storage/migrate.js'
import { fixedClock, sequentialIds } from '../../../src/runtime.js'
import { sharedRegistry, testConfig } from '../../helpers.js'
import type { ActorResolver } from '../../../src/agent/confirmService.js'

/** Like `startApp`, plus the test-only fault plan, a recording sleep and the exposed services. */
export async function startAppWith(o: { dir: string; faults: FaultPlan; sleeps: number[]; config?: Partial<Config>; actorOf?: ActorResolver }) {
  const db = openDb(o.dir)
  runMigrations(db)
  const app = await buildApp({
    config: testConfig(o.dir, { LOG_LEVEL: 'silent', ...o.config }),
    db,
    registry: await sharedRegistry(),
    clock: fixedClock('2026-01-05T09:00:00.000Z'),
    ids: sequentialIds('id'),
    webRoot: null,
    actorOf: o.actorOf,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
    faults: o.faults,
    retrySleep: async (ms) => {
      o.sleeps.push(ms)
    },
    exposeServices: true,
  })
  return {
    app,
    db,
    dir: o.dir,
    logs: [] as string[],
    async close() {
      await app.close()
      db.close()
    },
  }
}

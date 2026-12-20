// Must stay first: it installs the warning filter before node:sqlite loads.
import '../warnings.js'
import { buildApp } from '../app.js'
import { loadConfig } from '../config.js'
import type { SseHooks } from '../http/sse.js'
import { createFaultPlan } from '../agent/recovery/faults.js'
import { loadRegistry } from '../registry/index.js'
import { openDb } from '../storage/db.js'
import { runMigrations } from '../storage/migrate.js'
import { SEED_CLOCK_ISO } from '../storage/seed.js'
import { offsetClock } from './clock.js'
import { registerE2eRoutes } from './routes.js'

/**
 * Browser-test entry. It is the normal server plus one fault hook: a POST that carries the header
 * `x-e2e-drop-after: N` has its stream cut before event N is written. It also injects the failures that e2e/recovery.spec.ts expects. The resume GET never carries it.
 * It is never imported by the production entry and refuses to start in production.
 */
async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production' || process.env.ASK_AI_E2E_FAULTS !== '1') {
    process.stderr.write('ask-ai e2e: refusing to start (needs ASK_AI_E2E_FAULTS=1 and a non-production NODE_ENV)\n')
    process.exit(1)
  }
  const config = loadConfig(process.env)
  const db = openDb(config.dataDir)
  runMigrations(db)
  const registry = await loadRegistry()
  const hooks: SseHooks = {
    beforeWrite({ req, seq }) {
      const n = Number(req.headers['x-e2e-drop-after'])
      return req.method === 'POST' && Number.isInteger(n) && n === seq ? 'drop' : undefined
    },
  }
  // One contact per browser project fails its owner change three times (all the attempts of one run), then works.
  const faults = createFaultPlan(['contact-comm-nophone', 'contact-cust-d16-void'].map((targetId) => ({ actionId: 'M01.A07', targetId, times: config.ASK_AI_ACTION_MAX_ATTEMPTS, effect: { kind: 'fail_transient' as const } })))
  // Seed dates are anchored to SEED_CLOCK_ISO, so "last week" and "15 days overdue" must resolve against it.
  const clock = offsetClock(SEED_CLOCK_ISO)
  const app = await buildApp({ config, db, registry, sseHooks: hooks, faults, clock })
  registerE2eRoutes(app, { db, clock })
  const stop = (): void => {
    void app.close().finally(() => {
      db.close()
      process.exit(0)
    })
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  await app.listen({ port: config.PORT, host: config.HOST })
}

main().catch((err: unknown) => {
  process.stderr.write(`ask-ai e2e: failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})

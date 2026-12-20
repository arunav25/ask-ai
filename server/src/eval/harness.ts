import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../app.js'
import type { FaultRule } from '../agent/recovery/faults.js'
import { loadConfig } from '../config.js'
import { type MockProvider, createMockProvider } from '../llm/mockProvider.js'
import type { MockFixture } from '../llm/mockScript.js'
import type { LlmRequest } from '../llm/types.js'
import { type Registry, loadRegistry } from '../registry/index.js'
import { fixedClock, sequentialIds } from '../runtime.js'
import { type Db, openDb } from '../storage/db.js'
import { runMigrations } from '../storage/migrate.js'
import { SEED_TIMEZONE } from '../storage/fixtures/index.js'
import { seedDataDir } from '../storage/seed.js'
import { type Observer, createObserver } from './observer.js'
import type { Scenario } from './schema.js'

let registryPromise: Promise<Registry> | undefined
/** The catalog loads once per process. */
export const evalRegistry = (): Promise<Registry> => (registryPromise ??= loadRegistry())

export interface ScenarioApp {
  app: FastifyInstance
  db: Db
  dir: string
  mock: MockProvider
  observer: Observer
  registry: Registry
  dispose(): Promise<void>
}

/** Fixtures in the script that are never consumed. */
export const REUSABLE_FIXTURES = 1

const isRepair = (req: LlmRequest): boolean => req.messages.some((m) => m.role === 'user' && m.content.startsWith('Previous answer failed validation'))

/**
 * One fixture per scripted turn, consumed in order. It reads no user text, so the dataset holds no prompt to action table.
 * A correction round is a second model call within the same turn. The improved path starts one when the plan names an
 * action that was shown only as a stub. That call replays the turn's plan and consumes no fixture, so a scripted
 * turn gives the same result on both paths.
 */
export function scriptFor(s: Scenario): MockFixture[] {
  let last: unknown
  const turns = s.turns.map((t): MockFixture => ({
    when: (req) => req.purpose === 'plan' && !isRepair(req),
    output: () => {
      last = t.plan
      return { kind: 'json' as const, value: t.plan }
    },
  }))
  const repair: MockFixture = { when: (req) => req.purpose === 'plan' && isRepair(req) && last !== undefined, output: () => ({ kind: 'json' as const, value: last }), repeat: true }
  return [...turns, repair]
}

/**
 * A fresh data dir per scenario: migrated, seeded, then the scenario timezone and clock applied.
 * The agent, validator, executor and handlers are the real ones. Only the planner model is scripted.
 */
export async function bootScenarioApp(s: Scenario, registry: Registry, opts: { env?: Record<string, string> } = {}): Promise<ScenarioApp> {
  if (process.env.NODE_ENV === 'production') throw new Error('The evaluation harness is refused in production.')
  const dir = mkdtempSync(join(tmpdir(), 'askai-eval-'))
  let db: Db | undefined
  let app: FastifyInstance | undefined
  try {
    seedDataDir(dir)
    db = openDb(dir)
    runMigrations(db)
    if (s.timezone !== SEED_TIMEZONE) db.run('UPDATE workspace_settings SET timezone = ?', s.timezone)
    const rules: FaultRule[] = (s.faults ?? []).map((f) => ({
      actionId: f.actionId,
      callIndex: f.callIndex,
      targetId: f.targetId,
      times: f.times,
      effect: f.effect === 'fail_definite' ? { kind: 'fail_definite' } : { kind: f.effect },
    }))
    const observer = createObserver(rules)
    const mock = createMockProvider({ script: scriptFor(s) })
    const config = loadConfig({
      ASK_AI_LLM_PROVIDER: 'mock',
      ASK_AI_DATA_DIR: dir,
      LOG_LEVEL: 'silent',
      ASK_AI_LLM_BACKOFF_MS: '0',
      ASK_AI_LLM_BACKOFF_CAP_MS: '0',
      ASK_AI_RETRY_BACKOFF_MS: '0',
      ASK_AI_RETRY_BACKOFF_CAP_MS: '0',
      ...opts.env,
    })
    app = await buildApp({
      config,
      db,
      registry,
      clock: fixedClock(s.clock),
      ids: sequentialIds('id'),
      provider: mock,
      faults: observer.plan,
      retrySleep: async () => {},
      webRoot: null,
      logStream: new Writable({ write: (_c, _e, cb) => cb() }),
    })
    const [d, a] = [db, app]
    return {
      app: a,
      db: d,
      dir,
      mock,
      observer,
      registry,
      async dispose() {
        await a.close().catch(() => {})
        d.close()
        rmSync(dir, { recursive: true, force: true })
      },
    }
  } catch (e) {
    await app?.close().catch(() => {})
    db?.close()
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
}

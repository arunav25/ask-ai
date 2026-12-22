import type { Workspace } from '../src/registry/types.js'
import { rmSync } from 'node:fs'
import { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import type { Config } from '../src/config.js'
import type { Scheduler } from '../src/llm/scheduler.js'
import type { LlmProvider } from '../src/llm/types.js'
import { type Registry, loadRegistry } from '../src/registry/index.js'
import type { ActorResolver } from '../src/agent/confirmService.js'
import { type Clock, fixedClock, sequentialIds } from '../src/runtime.js'
import { type Db, openDb } from '../src/storage/db.js'
import { MIGRATIONS, type Migration, runMigrations } from '../src/storage/migrate.js'
import { seedDataDir } from '../src/storage/seed.js'
import { trackedTempDir } from './tempDirs.js'

/** A new temp data folder, removed after the current test file (see tempDirs.ts). */
export function tempDir(): string {
  return trackedTempDir('askai-test-')
}

export function testConfig(dataDir: string, over: Partial<Config> = {}): Config {
  return {
    PORT: 3000,
    HOST: '127.0.0.1',
    ASK_AI_LLM_PROVIDER: 'mock',
    LOG_LEVEL: 'silent',
    ASK_AI_LLM_TIMEOUT_MS: 100,
    ASK_AI_MAX_MESSAGE_CHARS: 4000,
    ASK_AI_HISTORY_LIMIT: 20,
    ASK_AI_LLM_MAX_RETRIES: 2,
    ASK_AI_LLM_BACKOFF_MS: 0,
    ASK_AI_LLM_BACKOFF_CAP_MS: 0,
    ASK_AI_ACTION_TIMEOUT_MS: 5000,
    ASK_AI_ACTION_MAX_ATTEMPTS: 3,
    ASK_AI_RETRY_BACKOFF_MS: 0,
    ASK_AI_RETRY_BACKOFF_CAP_MS: 0,
    ASK_AI_RUN_MAX_RETRIES: 20,
    ASK_AI_LLM_MAX_REPAIRS: 1,
    ASK_AI_LLM_MAX_TOKENS: 1024,
    ASK_AI_LLM_TOTAL_TIMEOUT_MS: 5000,
    ASK_AI_PRICE_INPUT_PER_MTOK: 3,
    ASK_AI_PRICE_OUTPUT_PER_MTOK: 15,
    ASK_AI_PRICE_CACHE_READ_PER_MTOK: 0.3,
    ASK_AI_PRICE_CACHE_WRITE_PER_MTOK: 3.75,
    ASK_AI_PRICE_SOURCE: 'https://example.com/pricing',
    ASK_AI_PRICE_AS_OF: '2026-01-01',
    ASK_AI_RETRIEVAL_BUDGET: 12,
    ASK_AI_AGENT_MAX_STEPS: 8,
    ASK_AI_BULK_THRESHOLD: 5,
    ASK_AI_CONFIRMATION_TTL_MS: 900_000,
    ASK_AI_MAX_CONFIRM_TARGETS: 50,
    ASK_AI_SSE_HEARTBEAT_MS: 15_000,
    ASK_AI_TURN_BUFFER_MAX: 200,
    ASK_AI_TURN_TTL_MS: 600_000,
    ASK_AI_MAX_STREAMS_PER_ACTOR: 4,
    ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    dataDir,
    ...over,
  }
}

let registryPromise: Promise<Registry> | undefined
/** The catalog loads once per test file. */
export const sharedRegistry = (): Promise<Registry> => (registryPromise ??= loadRegistry())

export interface TestApp {
  app: FastifyInstance
  db: Db
  dir: string
  logs: string[]
  close(): Promise<void>
}

export async function startApp(
  opts: { dir?: string; provider?: LlmProvider; scheduler?: Scheduler; config?: Partial<Config>; webRoot?: string | null; logLevel?: Config['LOG_LEVEL']; clock?: Clock; actorOf?: ActorResolver; registry?: Registry; workspace?: Workspace; benchmarkFile?: string; benchmarkLiveDir?: string } = {},
): Promise<TestApp> {
  const dir = opts.dir ?? tempDir()
  const db = openDb(dir)
  runMigrations(db)
  const logs: string[] = []
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk))
      cb()
    },
  })
  const app = await buildApp({
    config: testConfig(dir, { LOG_LEVEL: opts.logLevel ?? 'silent', ...opts.config }),
    db,
    registry: opts.registry ?? (await sharedRegistry()),
    clock: opts.clock ?? fixedClock('2026-01-05T09:00:00.000Z'),
    actorOf: opts.actorOf,
    ids: sequentialIds('id'),
    provider: opts.provider,
    scheduler: opts.scheduler,
    webRoot: opts.webRoot === undefined ? null : opts.webRoot,
    logStream,
    workspace: opts.workspace,
    benchmarkFile: opts.benchmarkFile,
    benchmarkLiveDir: opts.benchmarkLiveDir,
  })
  return {
    app,
    db,
    dir,
    logs,
    async close() {
      await app.close()
      db.close()
    },
  }
}

export function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** Temp dir, migrated and seeded. */
export function seededDb(): { db: Db; dir: string } {
  const dir = tempDir()
  seedDataDir(dir)
  return { db: openDb(dir), dir }
}

/** Migrations whose file name sorts before `prefix` (for example '015' = everything up to 014). */
export const migrationsBefore = (prefix: string): Migration[] => MIGRATIONS.filter((m) => m.id < prefix)

/** Ids of the migrations from `prefix` on, in order: what upgrading from just before `prefix` applies. */
export const migrationIdsFrom = (prefix: string): string[] => MIGRATIONS.filter((m) => m.id >= prefix).map((m) => m.id)

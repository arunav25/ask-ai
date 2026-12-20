import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import type { Config } from '../src/config.js'
import type { LlmProvider } from '../src/llm/types.js'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { type Db, openDb } from '../src/storage/db.js'
import { runMigrations } from '../src/storage/migrate.js'
import { seedDataDir } from '../src/storage/seed.js'

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'askai-test-'))
}

export function testConfig(dataDir: string, over: Partial<Config> = {}): Config {
  return {
    PORT: 3000,
    HOST: '127.0.0.1',
    ASK_AI_LLM_PROVIDER: 'mock',
    LOG_LEVEL: 'silent',
    ASK_AI_LLM_TIMEOUT_MS: 1000,
    ASK_AI_MAX_MESSAGE_CHARS: 4000,
    ASK_AI_HISTORY_LIMIT: 20,
    ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    dataDir,
    ...over,
  }
}

export interface TestApp {
  app: FastifyInstance
  db: Db
  dir: string
  logs: string[]
  close(): Promise<void>
}

export async function startApp(
  opts: { dir?: string; provider?: LlmProvider; config?: Partial<Config>; webRoot?: string | null; logLevel?: Config['LOG_LEVEL'] } = {},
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
    clock: fixedClock('2026-01-05T09:00:00.000Z'),
    ids: sequentialIds('id'),
    provider: opts.provider,
    webRoot: opts.webRoot === undefined ? null : opts.webRoot,
    logStream,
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

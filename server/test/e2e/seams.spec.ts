import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { loadMockScript } from '../../src/agent/mockScriptLoader.js'
import { offsetClock } from '../../src/e2e/clock.js'
import { registerE2eRoutes } from '../../src/e2e/routes.js'
import { SEED_CLOCK_ISO } from '../../src/storage/seed.js'
import { type Db } from '../../src/storage/db.js'
import { cleanup, seededDb } from '../helpers.js'

const FIXTURES = join(import.meta.dirname, '../agent/fixtures')
const scripts = readdirSync(FIXTURES).filter((f) => /^e2e-.*\.json$/.test(f))

describe('offsetClock', () => {
  it('starts at the anchor and then follows real time', () => {
    let real = 1_000
    const clock = offsetClock(SEED_CLOCK_ISO, () => real)
    expect(clock.now().toISOString()).toBe(SEED_CLOCK_ISO)
    real += 2_500
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:02.500Z')
  })
  it('never runs behind the anchor and refuses a bad date', () => {
    let real = 5_000
    const clock = offsetClock(SEED_CLOCK_ISO, () => real)
    real = 1_000
    expect(clock.now().toISOString()).toBe(SEED_CLOCK_ISO)
    expect(() => offsetClock('not a date')).toThrow(/invalid anchor/)
  })
})

describe('e2e state routes', () => {
  let h: { db: Db; dir: string } | undefined
  const env = { ...process.env }
  afterEach(() => {
    process.env = { ...env }
    if (h) cleanup(h.dir)
    h = undefined
  })
  async function boot() {
    process.env.ASK_AI_E2E_FAULTS = '1'
    h = seededDb()
    const app = Fastify()
    registerE2eRoutes(app, { db: h.db, clock: offsetClock(SEED_CLOCK_ISO) })
    await app.ready()
    return app
  }

  it('refuses to register without the gate or in production', () => {
    h = seededDb()
    const deps = { db: h.db, clock: offsetClock(SEED_CLOCK_ISO) }
    delete process.env.ASK_AI_E2E_FAULTS
    expect(() => registerE2eRoutes(Fastify(), deps)).toThrow(/ASK_AI_E2E_FAULTS=1/)
    process.env.ASK_AI_E2E_FAULTS = '1'
    process.env.NODE_ENV = 'production'
    expect(() => registerE2eRoutes(Fastify(), deps)).toThrow(/non-production/)
  })

  it('returns whitelisted rows with filters and rejects anything else', async () => {
    const app = await boot()
    const ping = await app.inject('/__e2e/ping')
    expect(ping.json()).toMatchObject({ e2e: true })
    const rows = await app.inject('/__e2e/state/contacts?id=contact-sarah-chen,contact-sarah-okafor')
    expect(rows.json().items.map((c: { id: string }) => c.id)).toEqual(['contact-sarah-chen', 'contact-sarah-okafor'])
    expect((await app.inject('/__e2e/state/users')).statusCode).toBe(404)
    expect((await app.inject('/__e2e/state/contacts?password=x')).statusCode).toBe(400)
    expect((await app.inject(`/__e2e/state/contacts?id=${'a'.repeat(201)}`)).statusCode).toBe(400)
    // A filter value is a bound parameter, never SQL.
    const inj = await app.inject(`/__e2e/state/contacts?id=${encodeURIComponent("x' OR '1'='1")}`)
    expect(inj.json().count).toBe(0)
  })

  it('hashes business data, counts rows and ignores chat history', async () => {
    const app = await boot()
    const a = (await app.inject('/__e2e/hash')).json()
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(a.tables.tasks).toBeGreaterThan(0)
    expect(a.tables.messages).toBeUndefined()
    h!.db.run("UPDATE tasks SET title = title || ' x' WHERE id = (SELECT id FROM tasks LIMIT 1)")
    expect((await app.inject('/__e2e/hash')).json().hash).not.toBe(a.hash)
  })

  it('is not imported by the app or the production entry', () => {
    const src = join(import.meta.dirname, '../../src')
    for (const f of ['app.ts', 'main.ts']) expect(readFileSync(join(src, f), 'utf8')).not.toMatch(/e2e\//)
  })
})

describe('e2e mock scripts', () => {
  it('load as one list, and no two journey fixtures share a trigger', () => {
    const all = loadMockScript(scripts.map((f) => join(FIXTURES, f)).join(','))
    expect(all.length).toBeGreaterThan(30)
    const tags = scripts
      .filter((f) => f !== 'e2e-script.json')
      .flatMap((f) => (JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) as Array<{ match: { lastUserIncludes?: string } }>).map((x) => x.match.lastUserIncludes as string))
    expect(new Set(tags).size).toBe(tags.length)
    for (const t of tags) expect(t, 'every journey fixture has a trigger').toBeTruthy()
  })
  it('refuses a missing file', () => {
    expect(() => loadMockScript(join(FIXTURES, 'does-not-exist.json'))).toThrow()
  })
})

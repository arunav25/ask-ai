import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { mintGrant } from '../../src/agent/confirmGrant.js'
import { createDispatcher, createExecutionContext } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { openDb, type Db } from '../../src/storage/db.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../helpers.js'
import { planFixture } from '../agent/scripts.js'
import { attempts, generateInput } from '../smoke/generate.js'
import { makeTemplate, type Template } from '../smoke/harness.js'

const FOREIGN = 'ws-foreign'
const quiet = { info() {}, warn() {}, error() {} }

describe('workspace scoping of every handler', () => {
  let tpl: Template
  let db: Db
  beforeAll(() => {
    tpl = makeTemplate()
    // The seeded database, with every record moved to another workspace. The caller works in "default".
    db = openDb(tpl.dir)
  })
  afterAll(() => {
    db.close()
    tpl.dispose()
  })

  it('no action reads, changes or echoes a record of another workspace (all actions)', async () => {
    const registry = await sharedRegistry()
    db.exec('PRAGMA foreign_keys = OFF')
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").filter((t) => db.all<{ name: string }>(`PRAGMA table_info(${t.name})`).some((c) => c.name === 'workspace_id'))
    expect(tables.length).toBeGreaterThan(20)
    const skip = new Set(['workspace_settings'])
    const owned = tables.filter((t) => !skip.has(t.name))
    // The seed already holds a few rows of 'ws-other'. Park them first so the move cannot collide.
    for (const t of owned) db.run(`UPDATE ${t.name} SET workspace_id = 'ws-parked' WHERE workspace_id <> 'default'`)
    for (const t of owned) db.run(`UPDATE ${t.name} SET workspace_id = ? WHERE workspace_id = 'default'`, FOREIGN)
    // Only the foreign rows: a handler may create rows in its own workspace.
    const foreignHash = () => owned.map((t) => JSON.stringify(db.all(`SELECT * FROM ${t.name} WHERE workspace_id = ? ORDER BY id`, FOREIGN))).join('|')
    // The seeded ids, grouped by table. A record id from another workspace must not appear in any answer.
    const foreignIds = new Set<string>()
    for (const [, ids] of tpl.pools.byTable) for (const id of ids) if (id.length >= 6) foreignIds.add(id)

    const dispatcher = createDispatcher({ registry, log: quiet, requireConfirmation: true })
    const leaks: string[] = []
    let n = 0
    let tried = 0
    for (const summary of registry.list()) {
      const id = summary.id
      const hint = registry.modules().find((m) => m.id === summary.moduleId)?.name ?? ''
      const schema = registry.describe([id]).found[0]!.inputSchema
      for (const a of attempts().filter((x) => x.rank === 0 && x.optional === false).slice(0, 4)) {
        const input = generateInput(schema, { ...a, hint }, tpl.pools)
        const before = foreignHash()
        const ctx = createExecutionContext({ storage: db, clock: fixedClock('2026-01-05T09:00:00.000Z'), requestId: `authz-${++n}`, confirmation: mintGrant({ confirmationId: 'authz', actionIds: [id] }) })
        const r = await dispatcher.dispatch(id, input, ctx)
        tried++
        if (foreignHash() !== before) leaks.push(`${id}:modified`)
        const echoed = JSON.stringify(input)
        const body = JSON.stringify(r.ok ? r.output : r.error)
        for (const f of foreignIds) if (body.includes(f) && !echoed.includes(f)) { leaks.push(`${id}:${f}`); break }
      }
    }
    expect(tried).toBeGreaterThan(500)
    expect(leaks).toEqual([])
  }, 300_000)
})

describe('conversation and confirmation routes', () => {
  let t: TestApp
  beforeAll(async () => {
    const d = tempDir()
    seedDataDir(d)
    t = await startApp({
      dir: d,
      provider: createMockProvider({ script: [planFixture({ kind: 'answer', text: 'SECRET-BODY-TEXT' }, { repeat: true })] }),
      actorOf: (req) => ({ id: String(req.headers['x-actor'] ?? 'user-a'), role: 'admin', kind: 'system' }),
    })
  })
  afterAll(async () => {
    await t.close()
    cleanup(t.dir)
  })

  it('another actor gets the same answer as for a missing conversation, with no data', async () => {
    const chat = await t.app.inject({ method: 'POST', url: '/api/chat', headers: { 'x-actor': 'user-a' }, payload: { message: 'hello there' } })
    const id = chat.json().conversationId
    for (const [method, path] of [['GET', ''], ['GET', '/traces'], ['POST', '/cancel']] as const) {
      const foreign = await t.app.inject({ method, url: `/api/conversations/${id}${path}`, headers: { 'x-actor': 'user-b' }, payload: method === 'POST' ? {} : undefined })
      const missing = await t.app.inject({ method, url: `/api/conversations/does-not-exist${path}`, headers: { 'x-actor': 'user-b' }, payload: method === 'POST' ? {} : undefined })
      expect(foreign.statusCode).toBe(404)
      expect(foreign.statusCode).toBe(missing.statusCode)
      expect(foreign.body).toBe(missing.body)
      expect(foreign.body).not.toContain('SECRET-BODY-TEXT')
    }
    const post = await t.app.inject({ method: 'POST', url: '/api/chat', headers: { 'x-actor': 'user-b' }, payload: { message: 'continue', conversationId: id } })
    expect(post.statusCode).toBe(404)
    expect(post.body).not.toContain('SECRET-BODY-TEXT')
  })

  it('D06: a missing confirmation and a foreign one are indistinguishable', async () => {
    const chat = await t.app.inject({ method: 'POST', url: '/api/chat', headers: { 'x-actor': 'user-a' }, payload: { message: 'hi' } })
    const conversationId = chat.json().conversationId
    const body = { conversationId, token: 'A'.repeat(43) }
    for (const action of ['approve', 'decline']) {
      const missing = await t.app.inject({ method: 'POST', url: `/api/confirmations/nope/${action}`, headers: { 'x-actor': 'user-a' }, payload: body })
      const foreign = await t.app.inject({ method: 'POST', url: `/api/confirmations/nope/${action}`, headers: { 'x-actor': 'user-b' }, payload: body })
      expect(missing.statusCode).toBe(403)
      expect(missing.body).toBe(foreign.body)
      expect(missing.json().error.code).toBe('confirmation_forbidden')
    }
  })
})

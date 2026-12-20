import { afterEach, describe, expect, it } from 'vitest'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { type TestApp, cleanup, startApp, tempDir } from '../helpers.js'
import { createContact, planFixture } from '../agent/scripts.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) {
    await t.close()
    cleanup(t.dir)
  }
  t = undefined
})

const KEY = 'sk-ant-api03-E2ESENTINEL0123456789abcdef'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJlMmUifQ.ZTJlc2lnbmF0dXJl'

describe('secrets in logs and traces', () => {
  it('stored traces and log lines hold no seeded secret', async () => {
    const dir = tempDir()
    seedDataDir(dir)
    const plan = createContact(KEY, 'Tester', 'sec@example.test')
    t = await startApp({ dir, logLevel: 'info', provider: createMockProvider({ script: [planFixture(plan, { repeat: true })] }) })
    const res = await t.app.inject({ method: 'POST', url: '/api/chat', headers: { authorization: `Bearer ${JWT}`, cookie: 'session=e2ecookie12345' }, payload: { message: `Create contact ${KEY} Tester sec@example.test ${JWT}` } })
    expect(res.statusCode).toBe(200)
    const stored = JSON.stringify(t.db.all('SELECT trace FROM agent_traces'))
    const logs = t.logs.join('')
    for (const s of [KEY, JWT, 'e2ecookie12345']) {
      expect(stored).not.toContain(s)
      expect(logs).not.toContain(s)
    }
    expect(logs.length).toBeGreaterThan(0)
  })

  it('an unexpected error is logged without its secret', async () => {
    const dir = tempDir()
    seedDataDir(dir)
    t = await startApp({ dir, logLevel: 'info' })
    t.app.get('/boom', async () => {
      throw new Error(`upstream rejected ${KEY}`)
    })
    const res = await t.app.inject({ method: 'GET', url: '/boom' })
    expect(res.statusCode).toBe(500)
    expect(res.body).not.toContain(KEY)
    expect(t.logs.join('')).not.toContain(KEY)
    expect(t.logs.join('')).toContain('unhandled error')
  })
})

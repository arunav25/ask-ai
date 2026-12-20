import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MOCK_TRIGGERS } from '../src/llm/mockTriggers.js'
import type { LlmProvider } from '../src/llm/types.js'
import { type TestApp, startApp, tempDir } from './helpers.js'

let t: TestApp | undefined
afterEach(async () => {
  await t?.close()
  t = undefined
})

const post = (app: TestApp['app'], payload: unknown) => app.inject({ method: 'POST', url: '/api/chat', payload: payload as object })

describe('health and 404', () => {
  it('serves the exact health shape', async () => {
    t = await startApp()
    const res = await t.app.inject('/health')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok', version: '0.1.0' })
  })

  it('returns JSON 404 for unknown routes', async () => {
    t = await startApp()
    for (const url of ['/nope', '/api/nope']) {
      const res = await t.app.inject(url)
      expect(res.statusCode).toBe(404)
      expect(res.json()).toEqual({ error: { code: 'not_found', message: 'Route not found' } })
    }
  })
})

describe('POST /api/chat', () => {
  it('replies through the mock provider and persists both messages', async () => {
    t = await startApp()
    const res = await post(t.app, { message: '  hello  ' })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.assistantMessage.content).toBe('Mock reply #1: you said "hello"')
    expect(body.usage.calls).toBe(1)
    const conv = (await t.app.inject(`/api/conversations/${body.conversationId}`)).json()
    expect(conv.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant'])
  })

  it('continues an existing conversation and keeps conversations isolated', async () => {
    t = await startApp()
    const a = (await post(t.app, { message: 'one' })).json()
    const b = (await post(t.app, { message: 'other' })).json()
    const a2 = (await post(t.app, { message: 'two', conversationId: a.conversationId })).json()
    expect(a2.assistantMessage.content).toContain('#2')
    expect(b.assistantMessage.content).toContain('#1')
    const conv = (await t.app.inject(`/api/conversations/${b.conversationId}`)).json()
    expect(conv.messages).toHaveLength(2)
  })

  it('validates input', async () => {
    t = await startApp()
    const cases = [{}, { message: '' }, { message: '   ' }, { message: 'x'.repeat(4001) }, { message: 'a', extra: 1 }, { message: 'a', conversationId: '../x' }]
    for (const c of cases) {
      const res = await post(t.app, c)
      expect(res.statusCode).toBe(400)
      expect(res.json().error.code).toBe('validation_error')
    }
    const bad = await t.app.inject({ method: 'POST', url: '/api/chat', headers: { 'content-type': 'application/json' }, payload: '{nope' })
    expect(bad.statusCode).toBe(400)
  })

  it('does not echo input values in validation details', async () => {
    t = await startApp()
    const res = await post(t.app, { message: 'secret-value', extra: 1 })
    expect(res.body).not.toContain('secret-value')
  })

  it('returns 404 for an unknown conversation and never creates it', async () => {
    t = await startApp()
    const res = await post(t.app, { message: 'hi', conversationId: 'client-chosen' })
    expect(res.statusCode).toBe(404)
    expect((await t.app.inject('/api/conversations/client-chosen')).statusCode).toBe(404)
  })

  it('rejects oversized bodies with 413', async () => {
    t = await startApp()
    const res = await post(t.app, { message: 'x'.repeat(40_000) })
    expect(res.statusCode).toBe(413)
    expect(res.json().error.code).toBe('payload_too_large')
  })

  it('maps provider errors to structured errors and keeps the user message', async () => {
    t = await startApp()
    const err = await post(t.app, { message: MOCK_TRIGGERS.error })
    expect(err.statusCode).toBe(502)
    expect(err.json().error.code).toBe('llm_error')
    const { conversationId } = err.json().error.details
    const conv = (await t.app.inject(`/api/conversations/${conversationId}`)).json()
    expect(conv.messages).toHaveLength(1)
    expect(conv.messages[0].role).toBe('user')

    const to = await post(t.app, { message: MOCK_TRIGGERS.timeout })
    expect(to.statusCode).toBe(504)
    expect(to.json().error.code).toBe('llm_timeout')
    const inv = await post(t.app, { message: MOCK_TRIGGERS.invalid })
    expect(inv.statusCode).toBe(502)
    expect(inv.json().error.code).toBe('llm_invalid_output')
  })

  it('enforces the real timeout on a hung provider', async () => {
    const hung: LlmProvider = { name: 'hung', complete: () => new Promise(() => {}) }
    t = await startApp({ provider: hung, config: { ASK_AI_LLM_TIMEOUT_MS: 100 } })
    const res = await post(t.app, { message: 'hi' })
    expect(res.statusCode).toBe(504)
  })

  it('sends only the history window to the provider', async () => {
    let seen = 0
    const spy: LlmProvider = {
      name: 'spy',
      async complete(r) {
        seen = r.messages.length
        return { text: 'ok', model: 's', latencyMs: 0, usage: { calls: 1, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 } }
      },
    }
    t = await startApp({ provider: spy })
    const first = (await post(t.app, { message: 'm0' })).json()
    for (let i = 1; i < 30; i++) await post(t.app, { message: `m${i}`, conversationId: first.conversationId })
    expect(seen).toBe(21) // system prompt plus 20 history messages
  })
})

describe('persistence', () => {
  it('keeps the conversation after the app is closed and reopened on the same dir', async () => {
    const dir = tempDir()
    t = await startApp({ dir })
    const { conversationId } = (await post(t.app, { message: 'remember me' })).json()
    await t.close()
    t = await startApp({ dir })
    const conv = (await t.app.inject(`/api/conversations/${conversationId}`)).json()
    expect(conv.messages[0].content).toBe('remember me')
    expect(conv.messages).toHaveLength(2)
  })
})

describe('logging', () => {
  it('writes JSON logs without message bodies or secrets', async () => {
    t = await startApp({ logLevel: 'info' })
    await t.app.inject({
      method: 'POST',
      url: '/api/chat?token=abc',
      headers: { authorization: 'Bearer SECRET-TOKEN', 'x-api-key': 'SECRET-KEY' },
      payload: { message: 'private text' },
    })
    expect(t.logs.length).toBeGreaterThan(0)
    for (const line of t.logs) JSON.parse(line)
    const all = t.logs.join('')
    expect(all).not.toContain('SECRET-TOKEN')
    expect(all).not.toContain('SECRET-KEY')
    expect(all).not.toContain('private text')
    expect(all).not.toContain('token=abc')
  })
})

describe('static serving', () => {
  it('serves index.html at / and API still works', async () => {
    const root = join(tempDir(), 'dist')
    mkdirSync(root)
    writeFileSync(join(root, 'index.html'), '<html><body><div id="app"></div></body></html>')
    t = await startApp({ webRoot: root })
    const res = await t.app.inject('/')
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<div id="app"')
    expect(res.headers['content-security-policy']).toContain("default-src 'self'")
    expect((await t.app.inject('/missing.js')).json().error.code).toBe('not_found')
    expect((await t.app.inject('/health')).statusCode).toBe(200)
  })

  it('still serves health and JSON 404 when the web build is missing', async () => {
    t = await startApp({ webRoot: join(tempDir(), 'absent') })
    expect((await t.app.inject('/health')).statusCode).toBe(200)
    expect((await t.app.inject('/')).statusCode).toBe(404)
  })
})

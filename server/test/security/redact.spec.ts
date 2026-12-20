import { Writable } from 'node:stream'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { maskPii } from '../../src/agent/trace.js'
import { loggerOptions } from '../../src/logger.js'
import { redactSecrets } from '../../src/llm/redact.js'
import { createRedactor } from '../../src/security/redact.js'

/** Seeded sentinels. None of them may appear in any output. */
const API_KEY = 'sk-ant-api03-SENTINELKEY0123456789abcdef'
const BEARER = 'Bearer SENTINELBEARERTOKEN123456'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZW50aW5lbCJ9.c2VudGluZWxzaWc'
const CONF = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1u' // 43 chars, base64url
const ENV_SECRET = 'env-secret-value-98765'
const SENTINELS = [API_KEY, BEARER.slice(7), JWT, CONF, ENV_SECRET, 'hunter2-password', '+1 555 010 9999', 'session=abc123cookie']

const r = createRedactor({ secrets: [ENV_SECRET] })
const leaks = (s: string) => SENTINELS.filter((x) => s.includes(x))

describe('redactor', () => {
  it('removes secret-shaped and known values from strings', () => {
    const out = r.string(`key ${API_KEY} auth ${BEARER} jwt ${JWT} conf ${CONF} env ${ENV_SECRET}`)
    expect(leaks(out)).toEqual([])
  })

  it('masks sensitive fields at any depth, in arrays, and survives cycles', () => {
    const cyc: Record<string, unknown> = { password: 'hunter2-password' }
    cyc.self = cyc
    const out = JSON.stringify(
      r.value({ a: { b: { c: [{ apiKey: API_KEY, phone: '+1 555 010 9999', cookie: 'session=abc123cookie', note: `see ${JWT}` }] } }, cyc, confirmationToken: CONF }),
    )
    expect(leaks(out)).toEqual([])
  })

  it('keeps ids, counts and statuses visible', () => {
    expect(r.value({ contactId: 'c-1', count: 3, status: 'ok' })).toEqual({ contactId: 'c-1', count: 3, status: 'ok' })
  })

  it('scrubs error message and stack', () => {
    const e = new Error(`failed with ${API_KEY} and ${ENV_SECRET}`)
    expect(leaks(JSON.stringify(r.error(e)))).toEqual([])
  })

  it('is exposed through the LLM helper and regression: D03 only sk-ant keys were covered', () => {
    expect(redactSecrets(`x ${BEARER} y ${JWT}`)).not.toContain('SENTINELBEARERTOKEN')
    expect(redactSecrets(`x ${JWT}`)).not.toContain(JWT)
  })
})

describe('logger', () => {
  const capture = () => {
    const lines: string[] = []
    const stream = new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) })
    return { lines, log: pino(loggerOptions('info', r), stream) }
  }

  it('D04: redacts nested fields, free text and error stacks', () => {
    const { lines, log } = capture()
    log.info({ deep: { a: { b: { token: CONF, apiKey: API_KEY } } }, headers: { cookie: 'session=abc123cookie' } }, `calling with ${BEARER}`)
    log.error({ err: new Error(`boom ${API_KEY} ${ENV_SECRET}`) }, 'failed')
    log.warn({ body: { password: 'hunter2-password', phone: '+1 555 010 9999' } }, 'bad request')
    expect(leaks(lines.join(''))).toEqual([])
    expect(lines.join('')).toContain('calling with')
  })

  it('control: the scanner does detect an unredacted value', () => {
    const lines: string[] = []
    const stream = new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) })
    pino({ level: 'info' }, stream).info({ apiKey: API_KEY }, 'x')
    expect(leaks(lines.join(''))).toContain(API_KEY)
  })
})

describe('trace masking', () => {
  it('D05: scrubs secret-shaped values under any key and caps long text', () => {
    const out = JSON.stringify(maskPii({ note: `use ${API_KEY} and ${JWT}`, long: 'x'.repeat(5000), nested: { value: BEARER } }))
    expect(leaks(out)).toEqual([])
    expect(out.length).toBeLessThan(1000)
  })

  it('D05: no longer masks harmless fields that contain "key"', () => {
    expect(maskPii({ keyword: 'renewal' })).toEqual({ keyword: 'renewal' })
  })
})

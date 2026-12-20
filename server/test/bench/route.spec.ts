import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type TestApp, startApp, tempDir } from '../helpers.js'

let t: TestApp | undefined
afterEach(async () => {
  await t?.close()
  t = undefined
})

const report = { label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK', meta: {}, mock: { targets: [] }, live: { status: 'unmeasured' } }

describe('GET /api/benchmarks/latest', () => {
  it('serves the report file as it is', async () => {
    const file = join(tempDir(), 'latest.json')
    writeFileSync(file, JSON.stringify(report))
    t = await startApp({ benchmarkFile: file })
    const res = await t.app.inject('/api/benchmarks/latest')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual(report)
    expect(res.headers['cache-control']).toBe('no-store')
  })
  it('ignores the query string: no client value reaches the filesystem', async () => {
    const file = join(tempDir(), 'latest.json')
    writeFileSync(file, JSON.stringify(report))
    t = await startApp({ benchmarkFile: file })
    const res = await t.app.inject('/api/benchmarks/latest?file=/etc/passwd&path=../../x')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual(report)
  })
  it('answers 404 with a clear message when there is no report', async () => {
    t = await startApp({ benchmarkFile: join(tempDir(), 'missing.json') })
    const res = await t.app.inject('/api/benchmarks/latest')
    expect(res.statusCode).toBe(404)
    expect(res.json().error.message).toMatch(/No benchmark report has been generated/)
  })
  it.each([
    ['malformed JSON', '{nope'],
    ['an unexpected shape', JSON.stringify({ hello: 1 })],
    ['an oversized file', ' '.repeat(1024 * 1024 + 1)],
  ])('answers 500 for %s', async (_n, text) => {
    const file = join(tempDir(), 'latest.json')
    writeFileSync(file, text)
    t = await startApp({ benchmarkFile: file })
    const res = await t.app.inject('/api/benchmarks/latest')
    expect(res.statusCode).toBe(500)
    expect(res.json().error.code).toBe('internal_error')
  })
})

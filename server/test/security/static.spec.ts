import { afterEach, describe, expect, it } from 'vitest'
import { defaultWebRoot } from '../../src/app.js'
import { existsSync } from 'node:fs'
import { type TestApp, cleanup, startApp } from '../helpers.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) {
    await t.close()
    cleanup(t.dir)
  }
  t = undefined
})

// Needs the web build. `npm run build` runs before `npm test`.
describe.skipIf(!existsSync(defaultWebRoot()))('static files after the @fastify/static upgrade', () => {
  it('serves index.html with no-cache and does not escape the web root', async () => {
    t = await startApp({ webRoot: defaultWebRoot() })
    const index = await t.app.inject({ method: 'GET', url: '/index.html' })
    expect(index.statusCode).toBe(200)
    expect(index.headers['cache-control']).toBe('no-cache')
    const escape = await t.app.inject({ method: 'GET', url: '/..%2f..%2fpackage.json' })
    expect(escape.statusCode).not.toBe(200)
  })
})

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempDir } from './helpers.js'

const main = join(import.meta.dirname, '../dist/main.js')
const built = existsSync(main)

describe.skipIf(!built)('built server process', () => {
  it('fails startup with a clear message for PORT=abc', () => {
    const r = spawnSync('node', [main], { env: { ...process.env, PORT: 'abc', ASK_AI_DATA_DIR: tempDir() }, encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('PORT')
  })

  it('boots, serves health, and shuts down on SIGTERM', async () => {
    const port = 3900 + Math.floor(Math.random() * 90)
    const child = spawn('node', [main], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ASK_AI_LLM_PROVIDER: 'mock', ASK_AI_DATA_DIR: tempDir(), LOG_LEVEL: 'silent' },
    })
    const exited = new Promise<number | null>((res) => child.on('exit', (c) => res(c)))
    try {
      let ok = false
      for (let i = 0; i < 50 && !ok; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`)
          ok = res.ok
          if (ok) expect(await res.json()).toEqual({ status: 'ok', version: '0.1.0' })
        } catch {
          await new Promise((r) => setTimeout(r, 100))
        }
      }
      expect(ok).toBe(true)
    } finally {
      child.kill('SIGTERM')
    }
    expect(await exited).toBe(0)
  })
})

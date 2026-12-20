import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PID_FILE, assertDemoDir, assertLoopback, assertNotRunning } from '../../../scripts/demo/guards.mjs'
import { openDb } from '../../src/storage/db.js'
import { dumpLogicalState, seedDataDir } from '../../src/storage/seed.js'
import { tempDir } from '../helpers.js'

const made: string[] = []
const demoDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'askai-demo-'))
  made.push(d)
  return d
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const state = (dir: string): string => {
  const db = openDb(dir)
  try {
    return JSON.stringify(dumpLogicalState(db))
  } finally {
    db.close()
  }
}

describe('demo reset guards', () => {
  it('accepts a temp askai-demo dir and the repo data/demo dir', () => {
    const d = demoDir()
    expect(assertDemoDir(d)).toBe(d)
    expect(assertDemoDir(join(process.cwd(), 'data', 'demo'))).toBe(join(process.cwd(), 'data', 'demo'))
  })

  it('rejects the data dir, the repo root, home, the fs root and an empty value', () => {
    for (const bad of [join(process.cwd(), 'data'), process.cwd(), process.env.HOME ?? '/home', '/', '']) expect(() => assertDemoDir(bad), bad).toThrow()
  })

  it('rejects a symlink and a non-empty dir without a database', () => {
    const real = demoDir()
    const link = join(tmpdir(), `askai-demo-link-${process.pid}`)
    symlinkSync(real, link)
    made.push(link)
    expect(() => assertDemoDir(link)).toThrow(/symlink/)
    const other = demoDir()
    mkdirSync(join(other, 'x'))
    writeFileSync(join(other, 'x', 'f'), 'x')
    expect(() => assertDemoDir(other)).toThrow(/askai.db/)
  })

  it('serves loopback hosts only', () => {
    expect(() => assertLoopback('127.0.0.1')).not.toThrow()
    expect(() => assertLoopback('0.0.0.0')).toThrow()
  })
})

describe('demo reset running-server guard', () => {
  it('refuses a dir whose pid file names a live process, and the reset CLI wrapper exits non-zero', () => {
    const dir = demoDir()
    seedDataDir(dir)
    writeFileSync(join(dir, PID_FILE), String(process.pid))
    expect(() => assertNotRunning(dir)).toThrow(/running/)
    expect(() => execFileSync('node', ['scripts/demo/reset.mjs'], { env: { ...process.env, ASK_AI_DEMO_DIR: dir }, stdio: 'pipe' })).toThrow()
  })

  it('ignores and removes a stale pid file', () => {
    const dir = demoDir()
    seedDataDir(dir)
    writeFileSync(join(dir, PID_FILE), '2147483646')
    expect(() => assertNotRunning(dir)).not.toThrow()
    expect(existsSync(join(dir, PID_FILE))).toBe(false)
  })
})

describe('demo reset', () => {
  it('gives the same data as a fresh seed, on every repeat', () => {
    const fresh = tempDir()
    seedDataDir(fresh)
    const expected = state(fresh)
    const dir = demoDir()
    seedDataDir(dir)
    // Reset twice through the npm wrapper.
    for (let i = 0; i < 2; i++) {
      execFileSync('node', ['scripts/demo/reset.mjs'], { env: { ...process.env, ASK_AI_DEMO_DIR: dir }, stdio: 'pipe' })
      expect(state(dir)).toBe(expected)
    }
  })
})

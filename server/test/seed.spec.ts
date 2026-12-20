import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from '../src/storage/db.js'
import { dumpLogicalState, resetDataDir, seedDataDir } from '../src/storage/seed.js'
import { tempDir } from './helpers.js'

function dump(dir: string): string {
  const db = openDb(dir)
  try {
    return JSON.stringify(dumpLogicalState(db))
  } finally {
    db.close()
  }
}

describe('seed and reset', () => {
  it('seed twice gives identical data', () => {
    const dir = tempDir()
    seedDataDir(dir)
    const first = dump(dir)
    seedDataDir(dir)
    expect(dump(dir)).toBe(first)
    expect(first).toContain('seed-conv-001')
  })

  it('two fresh seeds match', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    seedDataDir(b)
    expect(dump(a)).toBe(dump(b))
  })

  it('creates a missing data dir', () => {
    const dir = join(tempDir(), 'nested', 'data')
    seedDataDir(dir)
    expect(existsSync(join(dir, 'askai.db'))).toBe(true)
  })

  it('reset returns to the seeded state and keeps unrelated files', () => {
    const dir = tempDir()
    seedDataDir(dir)
    const seeded = dump(dir)
    const db = openDb(dir)
    db.run("INSERT INTO conversations (id, created_at, updated_at) VALUES ('mine','t','t')")
    db.close()
    writeFileSync(join(dir, 'keep.txt'), 'keep')
    expect(dump(dir)).not.toBe(seeded)
    resetDataDir(dir)
    expect(dump(dir)).toBe(seeded)
    expect(existsSync(join(dir, 'keep.txt'))).toBe(true)
  })

  it('touches nothing outside the data dir', () => {
    const parent = tempDir()
    const dir = join(parent, 'data')
    mkdirSync(join(parent, 'sibling'))
    writeFileSync(join(parent, 'sibling', 'f'), 'x')
    const before = readdirSync(parent, { recursive: true }).sort()
    seedDataDir(dir)
    resetDataDir(dir)
    const outside = readdirSync(parent, { recursive: true }).filter((p) => !String(p).startsWith('data'))
    expect(outside.sort()).toEqual(before)
  })

  it('refuses unsafe dirs', () => {
    expect(() => resetDataDir('/')).toThrow()
    expect(() => seedDataDir('')).toThrow()
  })
})

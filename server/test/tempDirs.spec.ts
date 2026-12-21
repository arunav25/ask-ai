import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { removeTrackedTempDirs, trackedTempDir } from './tempDirs.js'

describe('tracked temp folders', () => {
  it('are made under the temp directory and removed with their contents', () => {
    const a = trackedTempDir('askai-tracked-')
    const b = trackedTempDir('askai-tracked-')
    writeFileSync(join(a, 'askai.db'), 'x')
    expect(a.startsWith(tmpdir())).toBe(true)
    expect(existsSync(a) && existsSync(b)).toBe(true)
    removeTrackedTempDirs()
    expect(existsSync(a) || existsSync(b)).toBe(false)
  })

  it('removing twice is safe', () => {
    trackedTempDir('askai-tracked-')
    removeTrackedTempDirs()
    expect(() => removeTrackedTempDirs()).not.toThrow()
  })
})

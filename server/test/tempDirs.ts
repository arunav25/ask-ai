import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'

/**
 * Temporary folders made by tests. Each is removed after its test file (server/test/setup/temp-dirs.ts),
 * so test runs do not leave folders behind in the system temp directory.
 */
const made: string[] = []

/** A new empty folder under the system temp directory, removed after the current test file. */
export function trackedTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  made.push(d)
  return d
}

/** Removes every folder made by trackedTempDir so far. Only folders it made, and only under the temp directory. */
export function removeTrackedTempDirs(): void {
  const root = tmpdir() + sep
  for (const d of made.splice(0)) {
    if (d.startsWith(root)) rmSync(d, { recursive: true, force: true })
  }
}

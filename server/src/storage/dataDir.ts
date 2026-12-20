import { mkdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, parse, resolve } from 'node:path'

export const DB_FILES = ['askai.db', 'askai.db-wal', 'askai.db-shm'] as const

export class DataDirError extends Error {}

/** Resolves the directory and refuses unsafe locations (empty, a filesystem root or the home dir). */
export function assertSafeDataDir(dir: string): string {
  if (!dir || dir.trim() === '') throw new DataDirError('ASK_AI_DATA_DIR must not be empty')
  const abs = resolve(dir)
  let real = abs
  try {
    real = realpathSync(abs)
  } catch {
    // Not created yet: check the resolved path only.
  }
  for (const p of new Set([abs, real])) {
    if (p === parse(p).root) throw new DataDirError(`ASK_AI_DATA_DIR must not be a filesystem root: ${p}`)
    if (p === resolve(homedir())) throw new DataDirError(`ASK_AI_DATA_DIR must not be the home directory: ${p}`)
  }
  return real
}

/** Creates the directory if needed and proves it is writable. Returns the real path. */
export function assertWritableDataDir(dir: string): string {
  const abs = assertSafeDataDir(dir)
  try {
    mkdirSync(abs, { recursive: true })
    const probe = join(abs, `.write-probe-${process.pid}`)
    writeFileSync(probe, 'ok')
    unlinkSync(probe)
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    throw new DataDirError(`ASK_AI_DATA_DIR is not writable (${abs}): ${reason}`)
  }
  return assertSafeDataDir(abs)
}

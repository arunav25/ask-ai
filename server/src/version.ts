import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Reads the root package.json relative to this module, never the cwd. */
export function readVersion(): string {
  const path = fileURLToPath(new URL('../../package.json', import.meta.url))
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as { version?: string }
  return pkg.version ?? '0.0.0'
}

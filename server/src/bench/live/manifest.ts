import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Pricing } from '../../llm/cost.js'
import type { PathName } from '../types.js'

export interface RunManifest {
  version: 1
  kind: 'bench' | 'eval'
  provider: string
  model: string
  pricing: Pricing
  datasetVersion: string
  datasetRevision: number
  gitSha: string
  /** Ordered scenario ids after split, ids and subset. */
  selection: string[]
  paths: PathName[]
  reps: number
  timeoutMs: number
  seedNote: string
  /** Flags only. No environment value is ever written. */
  command: string
  startedAt: string
}

export interface SpendRow {
  key: string
  path: PathName
  id: string
  rep: number
  micros: number
  calls: number
  infra: boolean
}

export function writeJsonAtomic(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`)
  renameSync(tmp, file)
}

export const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** Why a resumed run may not continue in this folder, or null. A different git SHA only warns (see the report). */
export function checkResume(m: RunManifest, now: Omit<RunManifest, 'startedAt' | 'command' | 'gitSha'>): string | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const fields: Array<keyof typeof now> = ['kind', 'provider', 'model', 'pricing', 'datasetVersion', 'datasetRevision', 'selection', 'paths', 'reps', 'timeoutMs']
  const bad = fields.filter((k) => !same(m[k], now[k]))
  return bad.length ? `the folder was started with a different ${bad.join(', ')}. Use a new --label.` : null
}

export const spendFile = (dir: string): string => join(dir, 'spend.jsonl')
export const appendSpend = (dir: string, row: SpendRow): void => {
  mkdirSync(dir, { recursive: true })
  appendFileSync(spendFile(dir), `${JSON.stringify(row)}\n`)
}
/** A corrupt line (for example a run killed mid-write) is ignored. */
export function readSpend(dir: string): SpendRow[] {
  if (!existsSync(spendFile(dir))) return []
  const rows: SpendRow[] = []
  for (const line of readFileSync(spendFile(dir), 'utf8').split('\n')) {
    if (!line) continue
    try {
      rows.push(JSON.parse(line) as SpendRow)
    } catch {
      // ignore
    }
  }
  return rows
}

/** Removes temp files that a killed run left behind. */
export function removeStaleTemp(dir: string): void {
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name))
      else if (e.name.endsWith('.tmp')) rmSync(join(d, e.name), { force: true })
    }
  }
  if (existsSync(dir)) walk(dir)
}

export const isNonEmptyDir = (dir: string): boolean => existsSync(dir) && readdirSync(dir).length > 0

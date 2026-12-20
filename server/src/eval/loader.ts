import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readTodoCatalog } from '../registry/todoCatalog.js'
import { type Scenario, datasetFileSchema } from './schema.js'

/** Same depth in src/eval and dist/eval. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
export const SCENARIO_DIR = fileURLToPath(new URL('../../eval/scenarios/', import.meta.url))
export const PRD_PATH = join(REPO_ROOT, 'PRD.md')

export interface Dataset {
  datasetVersion: string
  revision: number
  scenarios: Scenario[]
}

export class DatasetError extends Error {}

/** Reads and validates every `*.json` file, sorted by scenario id. Duplicate ids are an error. */
export function loadDataset(dir: string = SCENARIO_DIR): Dataset {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  const scenarios: Scenario[] = []
  let datasetVersion = ''
  let revision = 0
  for (const f of files) {
    const parsed = datasetFileSchema.safeParse(JSON.parse(readFileSync(join(dir, f), 'utf8')))
    if (!parsed.success) throw new DatasetError(`${f}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    if (datasetVersion && parsed.data.datasetVersion !== datasetVersion) throw new DatasetError(`${f}: datasetVersion differs between files`)
    datasetVersion = parsed.data.datasetVersion
    revision = Math.max(revision, parsed.data.revision)
    scenarios.push(...parsed.data.scenarios)
  }
  const seen = new Set<string>()
  for (const s of scenarios) {
    if (seen.has(s.id)) throw new DatasetError(`duplicate scenario id ${s.id}`)
    seen.add(s.id)
  }
  scenarios.sort((a, b) => (a.id < b.id ? -1 : 1))
  return { datasetVersion, revision, scenarios }
}

/** The seven case types come from the coverage line of PRD.md, so no second list exists. */
export function parseCaseTypes(prd: string): string[] {
  const m = /\*\*Coverage\.\*\* Include ([^.]+?) cases\./.exec(prd)
  if (!m) throw new DatasetError('PRD.md: coverage line with the case types was not found')
  return m[1]!.split(/,\s*|\s+and\s+/).map((t) => t.trim().toLowerCase().replace(/-/g, '_')).filter(Boolean)
}
export const readCaseTypes = (path: string = PRD_PATH): string[] => parseCaseTypes(readFileSync(path, 'utf8'))
/** The 50 module ids come from the action catalog of TODO.md. */
export const readModuleIds = (): string[] => readTodoCatalog().modules.map((m) => m.id)

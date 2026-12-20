import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface TodoAction {
  id: string
  name: string
  moduleId: string
}
export interface TodoModule {
  id: string
  name: string
  actions: TodoAction[]
}
export interface TodoCatalog {
  modules: TodoModule[]
  actions: TodoAction[]
  byId: Map<string, TodoAction>
}
export class TodoCatalogError extends Error {
  constructor(public problems: string[]) {
    super(`Invalid TODO.md catalog:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'TodoCatalogError'
  }
}
export interface ParseOptions {
  expectedModules?: number
  actionsPerModule?: number
}

const MODULE_RE = /^### (M\d{2}) · (.+?)\s*$/
const ACTION_RE = /^- \[[ xX]\] (M\d{2})\.(A\d{2}) (.+?)\s*$/

export function parseTodoCatalog(markdown: string, opts: ParseOptions = {}): TodoCatalog {
  const expectedModules = opts.expectedModules ?? 50
  const perModule = opts.actionsPerModule ?? 10
  const problems: string[] = []
  const modules: TodoModule[] = []
  const byId = new Map<string, TodoAction>()
  let current: TodoModule | undefined
  let inSection = false
  for (const line of markdown.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      inSection = /^## Action catalog\b/.test(line)
      current = undefined
      continue
    }
    if (!inSection) continue
    const m = MODULE_RE.exec(line)
    if (m) {
      const id = m[1]!
      if (modules.some((x) => x.id === id)) problems.push(`duplicate module heading ${id}`)
      current = { id, name: m[2]!, actions: [] }
      modules.push(current)
      continue
    }
    const a = ACTION_RE.exec(line)
    if (!a) continue
    const id = `${a[1]}.${a[2]}`
    if (!current) {
      problems.push(`action ${id} appears outside a module`)
      continue
    }
    if (a[1] !== current.id) problems.push(`action ${id} is under module ${current.id}`)
    if (byId.has(id)) problems.push(`duplicate action ${id}`)
    const action = { id, name: a[3]!, moduleId: current.id }
    byId.set(id, action)
    current.actions.push(action)
    const expected = `A${String(current.actions.length).padStart(2, '0')}`
    if (a[2] !== expected) problems.push(`action ${id} is out of sequence (expected ${current.id}.${expected})`)
  }
  if (modules.length === 0) problems.push('no "## Action catalog" section with module headings found')
  else if (modules.length !== expectedModules) problems.push(`expected ${expectedModules} modules, found ${modules.length}`)
  for (const m of modules) if (m.actions.length !== perModule) problems.push(`module ${m.id} has ${m.actions.length} actions, expected ${perModule}`)
  if (problems.length) throw new TodoCatalogError(problems)
  return { modules, actions: modules.flatMap((m) => m.actions), byId }
}

export const DEFAULT_TODO_PATH = fileURLToPath(new URL('../../../TODO.md', import.meta.url))

export function readTodoCatalog(path: string = DEFAULT_TODO_PATH, opts?: ParseOptions): TodoCatalog {
  return parseTodoCatalog(readFileSync(path, 'utf8'), opts)
}

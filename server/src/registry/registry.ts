import { createHash } from 'node:crypto'
import { moduleOfAction } from './ids.js'
import type { AnyAction, Effect, ModuleDescriptor } from './types.js'
import { type CompiledAction, type JsonSchema, type RegistryProblem, validateAction, validateModuleShape } from './validate.js'

export type { JsonSchema, RegistryProblem }

export class RegistryError extends Error {
  constructor(public problems: RegistryProblem[]) {
    super(
      `Invalid action registry (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n` +
        problems.map((p) => `  - ${[p.file, p.actionId ?? p.moduleId].filter(Boolean).join(' ')}: ${p.message}`).join('\n'),
    )
    this.name = 'RegistryError'
  }
}

export interface ActionSummary {
  id: string
  moduleId: string
  name: string
  description: string
  effects: readonly Effect[]
}
export interface ActionDescription extends ActionSummary {
  inputSchema: JsonSchema
  outputSchema: JsonSchema
}
export interface ModuleSummary {
  id: string
  name: string
  description: string
  actionIds: string[]
}
export interface RegisteredAction {
  action: AnyAction
  summary: ActionSummary
  description: ActionDescription
  fullSchemaBytes: number
}

export const MAX_DESCRIBE_IDS = 25

export interface Registry {
  readonly version: string
  modules(): ModuleSummary[]
  list(filter?: { moduleId?: string }): ActionSummary[]
  get(id: string): RegisteredAction | undefined
  has(id: string): boolean
  describe(ids: readonly string[]): { found: ActionDescription[]; unknown: string[] }
  registerModule(m: ModuleDescriptor): void
  size(): { modules: number; actions: number }
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function createRegistry(modules: readonly ModuleDescriptor[] = []): Registry {
  let mods = new Map<string, ModuleSummary>()
  let actions = new Map<string, RegisteredAction>()
  let summaries: ActionSummary[] = []
  let version = ''

  function rebuild(): void {
    summaries = [...actions.values()].map((r) => r.summary).sort(byId)
    const hash = createHash('sha256')
    for (const r of [...actions.values()].sort((a, b) => byId(a.summary, b.summary))) {
      hash.update(JSON.stringify([r.description]))
    }
    version = hash.digest('hex').slice(0, 16)
  }

  function register(m: ModuleDescriptor): void {
    const problems = validateModuleShape(m)
    if (problems.length) throw new RegistryError(problems)
    if (mods.has(m.id)) throw new RegistryError([{ moduleId: m.id, message: `duplicate module id ${m.id}` }])
    const seen = new Set(actions.keys())
    const added: RegisteredAction[] = []
    for (const a of m.actions) {
      const r = validateAction(a, m, seen)
      problems.push(...r.problems)
      if (a && typeof a.id === 'string') seen.add(a.id)
      if (r.compiled) added.push(toRegistered(a, r.compiled))
    }
    if (problems.length) throw new RegistryError(problems)
    // Build then swap: a failed registration leaves the registry untouched.
    const nextMods = new Map(mods)
    const nextActions = new Map(actions)
    nextMods.set(m.id, { id: m.id, name: m.name, description: m.description, actionIds: added.map((r) => r.summary.id).sort() })
    for (const r of added) nextActions.set(r.summary.id, r)
    mods = nextMods
    actions = nextActions
    Object.freeze(m.actions)
    Object.freeze(m)
    rebuild()
  }

  const registry: Registry = {
    get version() {
      return version
    },
    modules: () => [...mods.values()].sort(byId),
    list: (filter) => (filter?.moduleId ? summaries.filter((s) => s.moduleId === filter.moduleId) : [...summaries]),
    get: (id) => actions.get(id),
    has: (id) => actions.has(id),
    describe(ids) {
      if (ids.length > MAX_DESCRIBE_IDS) throw new RegistryError([{ message: `describe accepts at most ${MAX_DESCRIBE_IDS} ids` }])
      const found: ActionDescription[] = []
      const unknown: string[] = []
      for (const id of ids) {
        const r = actions.get(id)
        if (r) found.push(r.description)
        else unknown.push(id)
      }
      return { found, unknown }
    },
    registerModule: register,
    size: () => ({ modules: mods.size, actions: actions.size }),
  }

  // Load all given modules, collecting problems across modules.
  const problems: RegistryProblem[] = []
  for (const m of [...modules].sort((a, b) => String(a?.id).localeCompare(String(b?.id)))) {
    try {
      register(m)
    } catch (e) {
      if (e instanceof RegistryError) problems.push(...e.problems)
      else throw e
    }
  }
  if (problems.length) throw new RegistryError(problems)
  rebuild()
  return registry
}

function toRegistered(a: AnyAction, c: CompiledAction): RegisteredAction {
  const summary: ActionSummary = { id: a.id, moduleId: moduleOfAction(a.id), name: a.name, description: a.description, effects: [...a.effects] }
  const description: ActionDescription = { ...summary, inputSchema: c.inputSchema, outputSchema: c.outputSchema }
  return { action: a, summary, description, fullSchemaBytes: JSON.stringify([c.inputSchema, c.outputSchema]).length }
}

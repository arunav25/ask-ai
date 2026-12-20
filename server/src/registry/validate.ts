import { z } from 'zod'
import { ACTION_ID_RE, EFFECTS, MODULE_ID_RE, moduleOfAction } from './ids.js'
import type { AnyAction, ModuleDescriptor } from './types.js'

export interface RegistryProblem {
  file?: string
  moduleId?: string
  actionId?: string
  message: string
}
export type JsonSchema = Record<string, unknown>

export interface CompiledAction {
  inputSchema: JsonSchema
  outputSchema: JsonSchema
}

function isZod(s: unknown): s is z.ZodType {
  return typeof s === 'object' && s !== null && '_zod' in s
}

function compile(s: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const json = z.toJSONSchema(s, { io, unrepresentable: 'throw' }) as JsonSchema
  delete json.$schema
  return json
}

/** Validates one action and compiles its schemas. Never throws. */
export function validateAction(a: AnyAction, mod: ModuleDescriptor, seen: Set<string>): { problems: RegistryProblem[]; compiled?: CompiledAction } {
  const problems: RegistryProblem[] = []
  const id = String(a?.id)
  const bad = (message: string) => problems.push({ moduleId: mod.id, actionId: id, message })
  if (typeof a?.id !== 'string' || !ACTION_ID_RE.test(a.id)) bad(`action id "${id}" must match Mnn.Ann`)
  else {
    if (moduleOfAction(a.id) !== mod.id) bad(`action id prefix does not match module ${mod.id}`)
    if (seen.has(a.id)) bad(`duplicate action id ${a.id}`)
  }
  if (a?.moduleId !== mod.id) bad(`action moduleId "${String(a?.moduleId)}" does not match module ${mod.id}`)
  if (typeof a?.name !== 'string' || !a.name.trim()) bad('name must be non-empty')
  if (typeof a?.description !== 'string' || !a.description.trim()) bad('description must be non-empty')
  if (typeof a?.execute !== 'function') bad('missing handler: execute must be a function')
  const eff = a?.effects
  if (!Array.isArray(eff) || eff.length === 0) bad('effects must be a non-empty array')
  else {
    const invalid = eff.filter((e) => !EFFECTS.includes(e))
    if (invalid.length) bad(`invalid effects value: ${invalid.map(String).join(', ')} (allowed: ${EFFECTS.join(', ')})`)
    if (new Set(eff).size !== eff.length) bad('effects must be unique')
    if (eff.includes('read') && eff.length > 1) bad('read cannot be combined with other effects')
  }
  let compiled: CompiledAction | undefined
  if (!isZod(a?.input) || !isZod(a?.output)) bad('bad schema: input and output must be zod schemas')
  else {
    try {
      const inputSchema = compile(a.input, 'input')
      const outputSchema = compile(a.output, 'output')
      if (inputSchema.type !== 'object') bad('bad schema: input must be an object schema')
      else compiled = { inputSchema, outputSchema }
    } catch (e) {
      bad(`bad schema: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { problems, compiled: problems.length ? undefined : compiled }
}

export function validateModuleShape(m: ModuleDescriptor): RegistryProblem[] {
  const problems: RegistryProblem[] = []
  if (typeof m?.id !== 'string' || !MODULE_ID_RE.test(m.id)) problems.push({ moduleId: String(m?.id), message: `module id "${String(m?.id)}" must match Mnn` })
  if (typeof m?.name !== 'string' || !m.name.trim()) problems.push({ moduleId: String(m?.id), message: 'module name must be non-empty' })
  if (!Array.isArray(m?.actions)) problems.push({ moduleId: String(m?.id), message: 'module actions must be an array' })
  return problems
}

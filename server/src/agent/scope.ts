import { createHash } from 'node:crypto'
import type { RegisteredAction } from '../registry/registry.js'
import type { ScopeStep } from '../domain/policy.js'
import { canonicalJson } from '../storage/stateHash.js'
import { isRef } from './planValidator.js'
import type { PlanStep } from './types.js'

const ID_KEY = /^(id|[a-z][A-Za-z0-9]*Id)$/
const IDS_KEY = /^(ids|[a-z][A-Za-z0-9]*Ids)$/

/**
 * Records a step changes. Uses the action's scope hint when present. Otherwise the primary keys:
 * `id`, required `<x>Id` fields that are not name-lookup fields, and `ids` / `<x>Ids` arrays.
 * Optional references such as `ownerId` are values to set, not targets.
 */
export function extractTargets(entry: RegisteredAction, args: Record<string, unknown>): { targets: string[]; unknownScope: boolean } {
  const module = entry.summary.moduleId
  const hint = entry.action.scope
  if (hint?.targets) return { targets: [...new Set(hint.targets(args).map((id) => `${module}:${id}`))], unknownScope: false }
  const schema = (entry.description?.inputSchema ?? {}) as { required?: string[]; properties?: Record<string, unknown> }
  const required = new Set(schema.required ?? [])
  const resolvers = entry.action.resolvers ?? {}
  const out = new Set<string>()
  let unknownScope = false
  const take = (v: unknown) => {
    if (typeof v === 'string') out.add(`${module}:${v}`)
    else if (isRef(v)) unknownScope = true
  }
  for (const [k, v] of Object.entries(args)) {
    if (ID_KEY.test(k) && (k === 'id' || required.has(k)) && !(k in resolvers)) take(v)
    else if (IDS_KEY.test(k)) {
      if (Array.isArray(v)) v.forEach(take)
      else if (isRef(v)) unknownScope = true
    }
  }
  // A mutating step with no primary key at all (a create) touches one new record.
  return { targets: [...out].sort(), unknownScope }
}

export function scopeStepOf(entry: RegisteredAction, step: Pick<PlanStep, 'id' | 'actionId' | 'scopeTarget'>, args: Record<string, unknown>): ScopeStep {
  // Code-built fan-out steps name their lead, so an assignment and its task count as one record.
  const { targets, unknownScope } = step.scopeTarget ? { targets: step.scopeTarget, unknownScope: false } : extractTargets(entry, args)
  return { stepId: step.id, actionId: step.actionId, effects: entry.summary.effects, targets, unknownScope, argNames: Object.keys(args) }
}

export const scopeHash = (ids: readonly string[]): string => createHash('sha256').update([...new Set(ids)].sort().join('\n')).digest('hex')

export const operationHash = (steps: ReadonlyArray<{ actionId: string; args: unknown }>): string =>
  createHash('sha256').update(canonicalJson(steps.map((s) => [s.actionId, s.args]))).digest('hex')


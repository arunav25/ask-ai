import type { SmartListModule } from '../../domain/types.js'

/** Pure smart-list filter DSL. No database or catalog imports: it only builds parameterised SQL text. */

export const FILTER_OPS = ['eq', 'neq', 'contains', 'starts_with', 'gt', 'gte', 'lt', 'lte', 'in', 'is_null', 'not_null'] as const
export type FilterOp = (typeof FILTER_OPS)[number]
export type FilterScalar = string | number | boolean
export type FilterLeaf = { field: string; op: FilterOp; value?: FilterScalar | Array<string | number> }
export type FilterNode = { all: FilterNode[] } | { any: FilterNode[] } | FilterLeaf

export const MAX_DEPTH = 3
export const MAX_LEAVES = 20
export const MAX_IN = 50

export class FilterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FilterError'
  }
}

type FieldType = 'text' | 'number' | 'date' | 'boolean' | 'enum'
interface FieldDef {
  column: string
  type: FieldType
}
const f = (column: string, type: FieldType): FieldDef => ({ column, type })

/** Per module whitelist: camelCase field name to column. Only these are ever put into SQL. */
export const FILTER_FIELDS: Record<SmartListModule, Record<string, FieldDef>> = {
  contacts: {
    firstName: f('first_name', 'text'), lastName: f('last_name', 'text'), email: f('email', 'text'), phone: f('phone', 'text'),
    companyId: f('company_id', 'text'), ownerId: f('owner_id', 'text'), marketingOptIn: f('marketing_opt_in', 'boolean'),
    archived: f('archived', 'boolean'), createdAt: f('created_at', 'date'),
  },
  companies: {
    name: f('name', 'text'), domain: f('domain', 'text'), ownerId: f('owner_id', 'text'), accountManagerId: f('account_manager_id', 'text'),
    archived: f('archived', 'boolean'), createdAt: f('created_at', 'date'),
  },
  leads: {
    contactId: f('contact_id', 'text'), campaignId: f('campaign_id', 'text'), status: f('status', 'enum'), ownerId: f('owner_id', 'text'),
    source: f('source', 'text'), score: f('score', 'number'), createdAt: f('created_at', 'date'),
  },
  opportunities: {
    name: f('name', 'text'), contactId: f('contact_id', 'text'), companyId: f('company_id', 'text'), pipelineId: f('pipeline_id', 'text'),
    stageId: f('stage_id', 'text'), ownerId: f('owner_id', 'text'), valueCents: f('value_cents', 'number'), currency: f('currency', 'text'),
    expectedClose: f('expected_close', 'date'), status: f('status', 'enum'), createdAt: f('created_at', 'date'),
  },
  tasks: {
    title: f('title', 'text'), contactId: f('contact_id', 'text'), ownerId: f('owner_id', 'text'), dueDate: f('due_date', 'date'),
    status: f('status', 'enum'), priority: f('priority', 'enum'), createdAt: f('created_at', 'date'),
  },
}

const OPS_BY_TYPE: Record<FieldType, readonly FilterOp[]> = {
  text: ['eq', 'neq', 'contains', 'starts_with', 'in', 'is_null', 'not_null'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is_null', 'not_null'],
  date: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_null', 'not_null'],
  boolean: ['eq', 'neq'],
  enum: ['eq', 'neq', 'in', 'is_null', 'not_null'],
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Checks shape, caps, whitelist, operator and value types. Throws FilterError. Returns the typed node. */
export function validateFilter(module: SmartListModule, input: unknown): FilterNode {
  const fields = FILTER_FIELDS[module]
  if (!fields) throw new FilterError(`unknown module ${String(module)}`)
  let leaves = 0
  const walk = (n: unknown, depth: number): FilterNode => {
    if (!isObj(n)) throw new FilterError('filter node must be an object')
    if (depth > MAX_DEPTH) throw new FilterError(`filter is nested deeper than ${MAX_DEPTH}`)
    const keys = Object.keys(n)
    if ('all' in n || 'any' in n) {
      const key = 'all' in n ? 'all' : 'any'
      if (keys.length !== 1) throw new FilterError(`${key} node must have no other keys`)
      const kids = n[key]
      if (!Array.isArray(kids) || kids.length === 0) throw new FilterError(`${key} needs at least one rule`)
      const out = kids.map((k) => walk(k, depth + 1))
      return (key === 'all' ? { all: out } : { any: out }) as FilterNode
    }
    if (++leaves > MAX_LEAVES) throw new FilterError(`filter has more than ${MAX_LEAVES} rules`)
    for (const k of keys) if (!['field', 'op', 'value'].includes(k)) throw new FilterError(`unknown key ${k}`)
    const { field, op, value } = n
    if (typeof field !== 'string' || !Object.hasOwn(fields, field)) throw new FilterError(`unknown field ${String(field).slice(0, 40)}`)
    const def = fields[field]!
    if (typeof op !== 'string' || !(FILTER_OPS as readonly string[]).includes(op)) throw new FilterError(`unknown operator ${String(op).slice(0, 20)}`)
    if (!OPS_BY_TYPE[def.type].includes(op as FilterOp)) throw new FilterError(`operator ${op} is not allowed on ${field}`)
    if (op === 'is_null' || op === 'not_null') {
      if (value !== undefined) throw new FilterError(`${op} takes no value`)
      return { field, op: op as FilterOp }
    }
    const scalarOk = (v: unknown): boolean => {
      if (def.type === 'number') return typeof v === 'number' && Number.isFinite(v)
      if (def.type === 'boolean') return typeof v === 'boolean'
      return typeof v === 'string' && v.length <= 200
    }
    if (op === 'in') {
      if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IN || !value.every(scalarOk)) {
        throw new FilterError(`in needs 1 to ${MAX_IN} values of the field type`)
      }
      return { field, op: 'in', value: value as Array<string | number> }
    }
    if (!scalarOk(value)) throw new FilterError(`value for ${field} must be a ${def.type === 'number' ? 'number' : def.type === 'boolean' ? 'boolean' : 'string'}`)
    return { field, op: op as FilterOp, value: value as FilterScalar }
  }
  return walk(input, 1)
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/** Builds a parameterised WHERE fragment. Call validateFilter first (compile validates again). */
export function compileFilter(module: SmartListModule, input: unknown): { where: string; params: Array<string | number> } {
  const root = validateFilter(module, input)
  const fields = FILTER_FIELDS[module]
  const params: Array<string | number> = []
  const walk = (n: FilterNode): string => {
    if ('all' in n) return `(${n.all.map(walk).join(' AND ')})`
    if ('any' in n) return `(${n.any.map(walk).join(' OR ')})`
    const def = fields[n.field]!
    const col = def.column
    const bind = (v: unknown): string => {
      params.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as string | number))
      return '?'
    }
    switch (n.op) {
      case 'eq': return `${col} = ${bind(n.value)}`
      case 'neq': return `${col} <> ${bind(n.value)}`
      case 'gt': return `${col} > ${bind(n.value)}`
      case 'gte': return `${col} >= ${bind(n.value)}`
      case 'lt': return `${col} < ${bind(n.value)}`
      case 'lte': return `${col} <= ${bind(n.value)}`
      case 'contains': return `${col} LIKE ${bind(`%${likeEscape(String(n.value))}%`)} ESCAPE '\\'`
      case 'starts_with': return `${col} LIKE ${bind(`${likeEscape(String(n.value))}%`)} ESCAPE '\\'`
      case 'in': return `${col} IN (${(n.value as unknown[]).map(bind).join(', ')})`
      case 'is_null': return `${col} IS NULL`
      case 'not_null': return `${col} IS NOT NULL`
    }
  }
  return { where: walk(root), params }
}

/** Reference semantics of the compiled SQL, for equivalence tests. `row` uses camelCase keys. */
export function matchesInMemory(module: SmartListModule, input: unknown, row: Record<string, unknown>): boolean {
  const root = validateFilter(module, input)
  const walk = (n: FilterNode): boolean => {
    if ('all' in n) return n.all.every(walk)
    if ('any' in n) return n.any.some(walk)
    const v = row[n.field] ?? null
    if (n.op === 'is_null') return v === null
    if (n.op === 'not_null') return v !== null
    if (v === null) return false
    const a = v as string | number | boolean
    const b = n.value as string | number | boolean
    switch (n.op) {
      case 'eq': return a === b
      case 'neq': return a !== b
      case 'gt': return a > b
      case 'gte': return a >= b
      case 'lt': return a < b
      case 'lte': return a <= b
      case 'contains': return String(a).toLowerCase().includes(String(b).toLowerCase())
      case 'starts_with': return String(a).toLowerCase().startsWith(String(b).toLowerCase())
      case 'in': return (n.value as unknown[]).includes(a)
    }
  }
  return walk(root)
}

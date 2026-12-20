/**
 * Schema-driven input generation for the smoke suite. A candidate input is built from the
 * action's JSON input schema and the ids found in a seeded database. `pick` selects which
 * candidate id, enum value or text to use, so two picks give two different valid-looking inputs.
 */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
interface Schema {
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  enum?: Json[]
  const?: Json
  format?: string
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  minItems?: number
  default?: Json
  anyOf?: Schema[]
  oneOf?: Schema[]
  additionalProperties?: boolean | Schema
}

export interface Pools {
  /** ids by table name, in primary key order */
  byTable: ReadonlyMap<string, readonly string[]>
  /** The same seeded rows (first few per table), to follow foreign keys between id fields. */
  rows: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>
}

export interface GenOptions {
  pick: number
  /** Which of the matching tables to take ids from (0 is the best match). */
  rank: number
  /** true: all optional fields. A number k: only the k-th optional field. false: required fields only. */
  optional: boolean | number
  /** Table-name hint for a bare `id` field (derived from the module name). */
  hint: string
}

const USER_STEMS = ['owner', 'assignee', 'user', 'rep', 'agent', 'member', 'author', 'actor', 'manager', 'host', 'creator', 'inviter', 'reviewer', 'requester']
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, '')
const singular = (s: string): string => (s.length <= 3 ? s : s.endsWith('ies') ? `${s.slice(0, -3)}y` : s.endsWith('sses') ? s.slice(0, -2) : s.endsWith('s') ? s.slice(0, -1) : s)

/** Candidate ids for a field, best table match first. */
export function candidatesFor(field: string, pools: Pools, hint: string): string[] {
  let stem = norm(field.replace(/(Ids?|_ids?)$/, ''))
  if (field === 'id' || stem === '' || SELF_STEMS.includes(stem)) stem = norm(hint)
  if (USER_STEMS.includes(stem)) stem = 'user'
  const s = singular(stem)
  const scored: Array<{ table: string; score: number }> = []
  for (const table of pools.byTable.keys()) {
    const t = singular(norm(table))
    const score = t === s ? 3 : t.endsWith(s) || t.startsWith(s) ? 2 : t.includes(s) || s.includes(t) ? 1 : 0
    if (score > 0 && s.length >= 3) scored.push({ table, score })
  }
  scored.sort((a, b) => b.score - a.score || (a.table < b.table ? -1 : 1))
  const out: string[] = []
  for (const { table } of scored) out.push(...(pools.byTable.get(table) ?? []).slice(0, 8))
  for (const ids of pools.byTable.values()) out.push(...ids.slice(0, 2))
  return [...new Set(out)]
}

const SELF_STEMS = ['source', 'target', 'primary', 'secondary', 'duplicate', 'from', 'to', 'survivor', 'winner', 'loser', 'merge', 'keep', 'remove']
const snake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

/** Tables that could hold the records an id field points to, best match first. */
function tablesFor(field: string, pools: Pools, hint: string): string[] {
  let stem = norm(field.replace(/(Ids?|_ids?)$/, ''))
  if (field === 'id' || stem === '' || SELF_STEMS.includes(stem)) stem = norm(hint)
  if (USER_STEMS.includes(stem)) stem = 'user'
  const s = singular(stem)
  if (s.length < 3) return []
  const h = norm(hint)
  const scored: Array<{ table: string; score: number }> = []
  for (const table of pools.byTable.keys()) {
    const n = norm(table)
    const t = singular(n)
    let score = t === s ? 3 : t.endsWith(s) ? 2.5 : t.startsWith(s) ? 2 : t.includes(s) || s.includes(t) ? 1 : 0
    if (score === 0) continue
    if (n.slice(0, 5) === h.slice(0, 5)) score += 0.5
    scored.push({ table, score })
  }
  return scored.sort((x, y) => y.score - x.score || (x.table < y.table ? -1 : 1)).map((x) => x.table)
}

/**
 * Picks one seeded row per id field and lets a child row decide its parents: for
 * `{workflowId, stepId}` the step row supplies `workflow_id`, so the pair is consistent.
 */
function consistentIds(props: Record<string, Schema>, pools: Pools, hint: string, pick: number, rank: number): Record<string, string> {
  const fields = Object.entries(props).filter(([k, v]) => isIdField(k) && v.type === 'string').map(([k]) => k)
  const fixed: Record<string, string> = {}
  fields.forEach((f, i) => {
    const tables = tablesFor(f, pools, hint)
    const rows = tables.length ? pools.rows.get(tables[rank % tables.length]!) : undefined
    if (!rows?.length) return
    const row = rows[(pick + (SELF_STEMS.includes(norm(f.replace(/Ids?$/, ''))) ? i : 0)) % rows.length]!
    fixed[f] ??= String(row.id)
    for (const g of fields) {
      const v = g !== f ? row[snake(g)] : undefined
      if (typeof v === 'string' && v) fixed[g] = v
    }
  })
  return fixed
}

const isIdField = (name: string): boolean => name === 'id' || /(Ids?|_ids?)$/.test(name)
const pad = (n: number): string => String(n).padStart(2, '0')

/** Plausible values for pattern-constrained strings. The first ones that match the schema pattern are used. */
const dictionary = (pick: number): string[] => [
  `smoke${pick}@example.com`,
  `+1-555-01${pad(10 + pick)}`,
  `smoke${pick}.example.com`,
  `smoke-${pick}.example.com`,
  `2026-02-${pad(10 + (pick % 15))}`,
  `${pad(9 + (pick % 8))}:00`,
  ['USD', 'EUR', 'GBP'][pick % 3]!,
  ['US', 'CA', 'GB'][pick % 3]!,
  `#33669${pick % 10}`,
  `smoke_${pick}`,
  `smoke-${pick}`,
  `SMOKE${pick}`,
  `1234`,
  ['image/png', 'application/pdf'][pick % 2]!,
  `/smoke/folder${pick}`,
  `smoke${pick}.png`,
  `smoke ${pick}`,
]

function text(name: string, s: Schema, pick: number): string {
  const n = norm(name)
  if (s.format === 'email' || /@/.test(s.pattern ?? '') || n.includes('email')) return `smoke${pick}.${n || 'user'}@example.com`
  if (n.includes('phone')) return `+1-555-01${pad(10 + pick)}`
  if (s.format === 'date') return `2026-02-${pad(10 + (pick % 15))}`
  if (s.format === 'date-time') return `2026-02-${pad(10 + (pick % 15))}T10:00:00.000Z`
  if (s.format === 'uri' || s.format === 'url' || n.includes('url')) return `https://example.com/smoke-${pick}`
  if (s.pattern) {
    const re = new RegExp(s.pattern)
    const fits = (v: string): boolean => re.test(v) && v.length >= (s.minLength ?? 0) && v.length <= (s.maxLength ?? Infinity)
    const hit = [...dictionary(pick)].filter(fits)
    // Prefer values that suit the field name, e.g. email for `email`.
    if (hit.length) return hit[0]!
  }
  const min = s.minLength ?? 1
  if (/^\^?\\d\{2\}:\\d\{2\}/.test(s.pattern ?? '') || n.endsWith('time') && !n.includes('date') && /:/.test(s.pattern ?? '')) return `${pad(9 + (pick % 8))}:00`
  if (n.includes('slug') || n.includes('code') || n.includes('handle')) return `smoke-${n}-${pick}`
  let v = `Smoke ${name} ${pick}`
  while (v.length < min) v += ' x'
  return s.maxLength ? v.slice(0, s.maxLength) : v
}

function gen(name: string, s: Schema, o: GenOptions, pools: Pools, salt: number): Json {
  if (s.const !== undefined) return s.const
  if (s.enum?.length) return s.enum[(o.pick + salt) % s.enum.length]!
  const alt = s.anyOf ?? s.oneOf
  if (alt?.length) return gen(name, alt[0]!, o, pools, salt)
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type
  switch (type) {
    case 'string': {
      if (isIdField(name)) {
        const c = candidatesFor(name, pools, o.hint)
        if (c.length) return c[(o.pick + salt) % c.length]!
      }
      return text(name, s, o.pick)
    }
    case 'integer':
    case 'number': {
      if (/version/i.test(name)) return 1
      const lo = s.minimum ?? 1
      const hi = s.maximum ?? lo + 1000
      const base = /limit|count|size/i.test(name) ? lo + (o.pick % 2) : lo + ((o.pick + salt) % 3)
      return Math.min(hi, Math.max(lo, base))
    }
    case 'boolean':
      return (o.pick + salt) % 2 === 1
    case 'array': {
      const item = s.items ?? { type: 'string' }
      const n = Math.max(1, s.minItems ?? 1)
      return Array.from({ length: n }, (_, i) => gen(name, item, o, pools, salt + i))
    }
    case 'object': {
      const out: Record<string, Json> = {}
      const props = s.properties ?? {}
      const req = new Set(s.required ?? [])
      let i = 0
      for (const [k, v] of Object.entries(props)) {
        i++
        const optIndex = Object.keys(props).filter((p) => !req.has(p)).indexOf(k)
        if (req.has(k) || o.optional === true || (typeof o.optional === 'number' && o.optional === optIndex)) out[k] = gen(k, v, o, pools, salt + i)
      }
      if (!Object.keys(props).length && s.additionalProperties && typeof s.additionalProperties === 'object') out[`k${o.pick}`] = gen('value', s.additionalProperties, o, pools, salt)
      return out
    }
    default:
      return `Smoke ${name} ${o.pick}`
  }
}

export function generateInput(schema: unknown, o: GenOptions, pools: Pools): Json {
  const root = { ...(schema as Schema), type: 'object' }
  const out = gen('input', root, o, pools, 0) as Record<string, Json>
  const fixed = consistentIds(root.properties ?? {}, pools, o.hint, o.pick, o.rank)
  for (const [k, v] of Object.entries(fixed)) if (k in out) out[k] = v
  return out
}

/** The ordered list of option sets the search tries, cheapest first. */
export function attempts(): Array<Pick<GenOptions, 'pick' | 'optional' | 'rank'>> {
  const out: Array<Pick<GenOptions, 'pick' | 'optional' | 'rank'>> = []
  const grid = (rank: number): void => {
    for (const optional of [false, true]) for (let pick = 0; pick < 12; pick++) out.push({ pick, optional, rank })
  }
  grid(0)
  // Search-like actions: one optional filter at a time.
  for (let k = 0; k < 8; k++) for (let pick = 0; pick < 3; pick++) out.push({ pick, optional: k, rank: 0 })
  grid(1)
  grid(2)
  return out
}

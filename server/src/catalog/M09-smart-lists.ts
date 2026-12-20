import { z } from 'zod'
import { SMART_LIST_MODULES, type SmartList, type SmartListModule } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import type { SqlValue } from '../storage/db.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { FILTER_FIELDS, FILTER_OPS, FilterError, compileFilter, validateFilter } from './_shared/filter.js'
import { readJson, writeJson } from './_shared/json.js'
import { type Page, likeContains, paginate } from './_shared/page.js'
import type { Scope } from './_shared/scope.js'
import { expectedVersion, idSchema, pageInput, pageOutput, shortText } from './_shared/schemas.js'

const moduleEnum = z.enum(SMART_LIST_MODULES)
const leaf = z.object({
  field: z.string().max(40),
  op: z.enum(FILTER_OPS),
  value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.union([z.string().max(200), z.number()])).max(50)]).optional(),
}).strict()
/** Flat input form: one level of all/any rules. Stored filters may nest to depth 3 (validated by validateFilter). */
const filterInput = z.object({ all: z.array(leaf).min(1).max(20).optional(), any: z.array(leaf).min(1).max(20).optional() }).strict()
  .describe('Rules. Use all (AND) or any (OR). Leaf: {field, op, value}. Ops: eq neq contains starts_with gt gte lt lte in is_null not_null.')

const filterOut = z.record(z.string(), z.unknown())
const listOut = z.object({
  id: z.string(), name: z.string(), module: moduleEnum, filter: filterOut, version: z.number().int(), createdAt: z.string(), updatedAt: z.string(),
}).strict()
const slim = z.object({ id: z.string(), name: z.string(), module: moduleEnum, version: z.number().int() }).strict()
const rowOut = z.object({ id: z.string(), label: z.string(), detail: z.string().nullable() }).strict()

const parseStored = (l: SmartList): Record<string, unknown> => readJson(filterOut, l.filterJson, {})
const toOut = (l: SmartList): z.input<typeof listOut> => ({
  id: l.id, name: l.name, module: l.module, filter: parseStored(l), version: l.version, createdAt: l.createdAt, updatedAt: l.updatedAt,
})

function checkFilter(module: SmartListModule, filter: unknown): string {
  try {
    validateFilter(module, filter)
  } catch (e) {
    if (e instanceof FilterError) fail('invalid_input', `Invalid filter: ${e.message}`)
    throw e
  }
  return writeJson(filter)
}

/** Re-validates the stored filter, since the stored JSON may be stale. */
function compileStored(l: SmartList): { where: string; params: Array<string | number> } {
  try {
    return compileFilter(l.module, JSON.parse(l.filterJson))
  } catch {
    return fail('invalid_state', `Stored filter is no longer valid (id: ${l.id})`)
  }
}

interface Target { table: string; label: string; detail: string; notMerged: boolean }
const TARGETS: Record<SmartListModule, Target> = {
  contacts: { table: 'contacts', label: "first_name || ' ' || last_name", detail: 'email', notMerged: true },
  companies: { table: 'companies', label: 'name', detail: 'domain', notMerged: true },
  leads: { table: 'leads', label: "'Lead for ' || contact_id", detail: 'status', notMerged: false },
  opportunities: { table: 'opportunities', label: 'name', detail: 'status', notMerged: false },
  tasks: { table: 'tasks', label: 'title', detail: 'status', notMerged: false },
}

function where(s: Scope, l: SmartList): { w: string; params: SqlValue[]; t: Target } {
  const t = TARGETS[l.module]
  const c = compileStored(l)
  const w = `workspace_id = ?${t.notMerged ? ' AND merged_into_id IS NULL' : ''} AND ${c.where}`
  return { w, params: [s.ws, ...c.params], t }
}

function matching(s: Scope, l: SmartList, p: { limit: number; offset: number }): Page<z.input<typeof rowOut>> {
  const { w, params, t } = where(s, l)
  return paginate(s, {
    select: `id, ${t.label} AS label, ${t.detail} AS detail`, from: t.table, where: w, params, order: 'label, id',
    map: (r) => ({ id: String(r.id), label: String(r.label), detail: r.detail === null ? null : String(r.detail) }),
  }, p)
}

const uniqueName = (s: Scope, base: string): string => {
  for (let i = 1; ; i++) {
    const name = `${base} (copy${i === 1 ? '' : ` ${i}`})`
    if (!s.repos.smartLists.find({ name })) return name
  }
}

const M = 'M09'
export default defineModule({
  id: M,
  name: 'Smart Lists',
  description: 'Saved, rule-based views over contacts, companies, leads, opportunities and tasks.',
  actions: [
    defineAction({
      id: 'M09.A01', moduleId: M, name: 'Create smart list', effects: ['write'],
      description: 'Saves a named rule-based list for one module. Use when: saving a search, building a segment. Returns: the list with its filter.',
      input: z.object({ name: shortText, module: moduleEnum, filter: filterInput }).strict(), output: listOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const filterJson = checkFilter(i.module, i.filter)
        const dup = s.repos.smartLists.find({ name: i.name })
        if (dup) fail('duplicate', `A smart list with this name already exists (id: ${dup.id})`)
        return toOut(s.repos.smartLists.insert({ id: s.newId('sl'), name: i.name, module: i.module, filterJson }))
      }),
    }),
    defineAction({
      id: 'M09.A02', moduleId: M, name: 'Get smart list definition', effects: ['read'],
      description: 'Reads one smart list with its rules. Use when: inspecting a list, checking its filter. Returns: the list.',
      input: z.object({ id: idSchema }).strict(), output: listOut,
      execute: (i, ctx) => read(ctx, (s) => toOut(mustFind(s.repos.smartLists, i.id, 'Smart list'))),
    }),
    defineAction({
      id: 'M09.A03', moduleId: M, name: 'List smart lists', effects: ['read'],
      description: 'Lists saved smart lists, optionally for one module or by name. Use when: browsing segments. Returns: a page of id, name, module.',
      input: z.object({ module: moduleEnum.optional(), query: z.string().trim().max(100).optional(), ...pageInput }).strict(), output: pageOutput(slim),
      execute: (i, ctx) => read(ctx, (s) => {
        const params: SqlValue[] = [s.ws]
        let w = 'workspace_id = ?'
        if (i.module) { w += ' AND module = ?'; params.push(i.module) }
        if (i.query) { w += " AND name LIKE ? ESCAPE '\\'"; params.push(likeContains(i.query)) }
        return paginate(s, {
          select: 'id, name, module, version', from: 'smart_lists', where: w, params, order: 'name, id',
          map: (r) => ({ id: String(r.id), name: String(r.name), module: r.module as SmartListModule, version: Number(r.version) }),
        }, i)
      }),
    }),
    defineAction({
      id: 'M09.A04', moduleId: M, name: 'Rename smart list', effects: ['write'],
      description: 'Renames a smart list. Use when: fixing a list name. Returns: the updated list.',
      input: z.object({ id: idSchema, name: shortText, expectedVersion }).strict(), output: listOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const row = mustFind(s.repos.smartLists, i.id, 'Smart list')
        const dup = s.repos.smartLists.find({ name: i.name })
        if (dup && dup.id !== row.id) fail('duplicate', `A smart list with this name already exists (id: ${dup.id})`)
        return toOut(updateRow(s.repos.smartLists, row, i.expectedVersion, { name: i.name }))
      }),
    }),
    defineAction({
      id: 'M09.A05', moduleId: M, name: 'Update filter rules', effects: ['write'],
      description: 'Replaces the rules of a smart list. Use when: changing who is in a segment. Returns: the updated list.',
      input: z.object({ id: idSchema, filter: filterInput, expectedVersion }).strict(), output: listOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const row = mustFind(s.repos.smartLists, i.id, 'Smart list')
        return toOut(updateRow(s.repos.smartLists, row, i.expectedVersion, { filterJson: checkFilter(row.module, i.filter) }))
      }),
    }),
    defineAction({
      id: 'M09.A06', moduleId: M, name: 'Preview matching records', effects: ['read'],
      description: 'Shows the records that match a smart list now. Use when: checking a segment, sampling members. Returns: a page of id, label, detail.',
      input: z.object({ id: idSchema, ...pageInput }).strict(), output: pageOutput(rowOut).extend({ module: moduleEnum }).strict(),
      execute: (i, ctx) => read(ctx, (s) => {
        const l = mustFind(s.repos.smartLists, i.id, 'Smart list')
        return { ...matching(s, l, i), module: l.module }
      }),
    }),
    defineAction({
      id: 'M09.A07', moduleId: M, name: 'Count matching records', effects: ['read'],
      description: 'Counts the records that match a smart list now. Use when: sizing a segment. Returns: the count.',
      input: z.object({ id: idSchema }).strict(), output: z.object({ id: z.string(), module: moduleEnum, count: z.number().int() }).strict(),
      execute: (i, ctx) => read(ctx, (s) => {
        const l = mustFind(s.repos.smartLists, i.id, 'Smart list')
        const { w, params, t } = where(s, l)
        const count = s.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t.table} WHERE ${w}`, ...params)?.n ?? 0
        return { id: l.id, module: l.module, count }
      }),
    }),
    defineAction({
      id: 'M09.A08', moduleId: M, name: 'Export matching records', effects: ['read'],
      description: 'Exports every matching record of a smart list, up to 1000 rows, as a local table payload. Use when: pulling a segment into a report. Returns: columns, rows, total, truncated.',
      input: z.object({ id: idSchema }).strict(),
      output: z.object({
        module: moduleEnum, columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
        total: z.number().int(), truncated: z.boolean(),
      }).strict(),
      execute: (i, ctx) => read(ctx, (s) => {
        const l = mustFind(s.repos.smartLists, i.id, 'Smart list')
        const { w, params, t } = where(s, l)
        const entries = Object.entries(FILTER_FIELDS[l.module])
        const total = s.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t.table} WHERE ${w}`, ...params)?.n ?? 0
        const raw = s.db.all<Record<string, unknown>>(
          `SELECT id, ${entries.map(([, d]) => d.column).join(', ')} FROM ${t.table} WHERE ${w} ORDER BY id LIMIT 1000`, ...params)
        const rows = raw.map((r) => [String(r.id), ...entries.map(([, d]) => {
          const v = r[d.column] ?? null
          return d.type === 'boolean' && v !== null ? v === 1 : (v as string | number | null)
        })])
        return { module: l.module, columns: ['id', ...entries.map(([k]) => k)], rows, total, truncated: total > rows.length }
      }),
    }),
    defineAction({
      id: 'M09.A09', moduleId: M, name: 'Duplicate smart list', effects: ['write'],
      description: 'Copies a smart list as "<name> (copy)", numbered when taken. Use when: starting a variant of a segment. Returns: the new list.',
      input: z.object({ id: idSchema }).strict(), output: listOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const src = mustFind(s.repos.smartLists, i.id, 'Smart list')
        return toOut(s.repos.smartLists.insert({ id: s.newId('sl'), name: uniqueName(s, src.name), module: src.module, filterJson: src.filterJson }))
      }),
    }),
    defineAction({
      id: 'M09.A10', moduleId: M, name: 'Delete smart list', effects: ['destructive'],
      description: 'Permanently deletes a smart list definition. Records are not touched. Use when: removing an unused segment. Returns: the deleted id.',
      input: z.object({ id: idSchema, expectedVersion }).strict(), output: z.object({ id: z.string(), deleted: z.literal(true) }).strict(),
      execute: (i, ctx) => write(ctx, (s) => {
        const row = mustFind(s.repos.smartLists, i.id, 'Smart list')
        if (i.expectedVersion !== undefined && i.expectedVersion !== row.version) {
          fail('version_conflict', `Version conflict (expected ${i.expectedVersion}, current ${row.version})`)
        }
        s.db.run('DELETE FROM smart_lists WHERE id = ? AND workspace_id = ?', row.id, s.ws)
        return { id: row.id, deleted: true as const }
      }),
    }),
  ],
})

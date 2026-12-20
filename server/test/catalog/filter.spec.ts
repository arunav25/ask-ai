import { describe, expect, it } from 'vitest'
import { FILTER_FIELDS, FilterError, compileFilter, matchesInMemory, validateFilter } from '../../src/catalog/_shared/filter.js'
import { SMART_LIST_MODULES } from '../../src/domain/types.js'
import { catalogHarness } from './_harness.js'

describe('smart list filter', () => {
  it('compiles to parameterised SQL', () => {
    const c = compileFilter('contacts', { all: [{ field: 'companyId', op: 'eq', value: 'co-acme' }, { field: 'archived', op: 'eq', value: false }] })
    expect(c.where).toBe('(company_id = ? AND archived = ?)')
    expect(c.params).toEqual(['co-acme', 0])
  })

  it('never puts caller text into SQL', () => {
    const evil = "x'; DROP TABLE contacts; --"
    const c = compileFilter('contacts', { any: [{ field: 'lastName', op: 'eq', value: evil }, { field: 'email', op: 'in', value: [evil] }] })
    expect(c.where).not.toContain('DROP')
    expect(c.params).toContain(evil)
  })

  it('rejects unknown fields, operators, injection field names and wrong types', () => {
    const bad = (f: unknown) => expect(() => validateFilter('contacts', f)).toThrow(FilterError)
    bad({ field: 'password', op: 'eq', value: 'x' })
    bad({ field: 'email; DROP TABLE contacts', op: 'eq', value: 'x' })
    bad({ field: 'email', op: 'regex', value: 'x' })
    bad({ field: 'email', op: 'gt', value: 'x' })
    bad({ field: 'archived', op: 'eq', value: 'no' })
    bad({ field: 'email', op: 'is_null', value: 'x' })
    bad({ field: 'email', op: 'eq', value: 1 })
    bad({ all: [] })
    bad({ all: [{ field: 'email', op: 'eq', value: 'x' }], extra: 1 })
    bad({ field: 'constructor', op: 'eq', value: 'x' })
  })

  it('caps depth, leaf count and IN size', () => {
    const leaf = { field: 'email', op: 'eq', value: 'a' }
    expect(() => validateFilter('contacts', { all: [{ all: [leaf] }] })).not.toThrow()
    expect(() => validateFilter('contacts', { all: [{ all: [{ all: [leaf] }] }] })).toThrow(/deeper/)
    expect(() => validateFilter('contacts', { all: Array.from({ length: 21 }, () => leaf) })).toThrow(/more than 20/)
    expect(() => validateFilter('contacts', { field: 'email', op: 'in', value: Array.from({ length: 51 }, (_, i) => `a${i}`) })).toThrow(FilterError)
  })

  it('has a whitelist for every smart list module', () => {
    for (const m of SMART_LIST_MODULES) expect(Object.keys(FILTER_FIELDS[m]).length).toBeGreaterThan(3)
  })

  it('SQL and in-memory evaluation agree on seeded rows', async () => {
    const h = await catalogHarness()
    const cases: Array<[Parameters<typeof compileFilter>[0], string, unknown]> = [
      ['contacts', 'contacts', { any: [{ field: 'lastName', op: 'starts_with', value: 'ch' }, { field: 'email', op: 'contains', value: 'NORTHWIND' }, { field: 'ownerId', op: 'is_null' }] }],
      ['contacts', 'contacts', { all: [{ field: 'marketingOptIn', op: 'eq', value: true }, { field: 'companyId', op: 'not_null' }] }],
      ['opportunities', 'opportunities', { all: [{ field: 'valueCents', op: 'gte', value: 450_000 }, { field: 'status', op: 'in', value: ['open', 'won'] }] }],
      ['opportunities', 'opportunities', { any: [{ field: 'stageId', op: 'neq', value: 'stage-prospecting' }, { field: 'ownerId', op: 'is_null' }] }],
      ['tasks', 'tasks', { all: [{ field: 'dueDate', op: 'lt', value: '2026-01-09' }, { field: 'priority', op: 'neq', value: 'low' }] }],
      ['leads', 'leads', { all: [{ field: 'score', op: 'gt', value: 20 }, { field: 'status', op: 'neq', value: 'new' }] }],
      ['companies', 'companies', { any: [{ field: 'domain', op: 'contains', value: 'globex' }, { field: 'archived', op: 'eq', value: true }] }],
    ]
    for (const [mod, table, filter] of cases) {
      const { where, params } = compileFilter(mod, filter)
      const sql = h.db.all<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`, ...params).map((r) => r.id)
      const repo = h.repos()[table as 'contacts']
      const mem = repo.list().filter((r) => matchesInMemory(mod, filter, r as unknown as Record<string, unknown>)).map((r) => r.id).sort()
      expect(sql, JSON.stringify(filter)).toEqual(mem)
      expect(sql.length).toBeGreaterThan(0)
    }
    h.close()
  })
})

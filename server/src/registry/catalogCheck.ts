import { performance } from 'node:perf_hooks'
import { type LoadOptions, loadDescriptors } from './loader.js'
import { type Registry, RegistryError, createRegistry } from './registry.js'
import { type TodoCatalog, TodoCatalogError, readTodoCatalog } from './todoCatalog.js'
import type { ModuleDescriptor } from './types.js'

export type CheckMode = 'partial' | 'strict'
export interface CheckReport {
  mode: CheckMode
  ok: boolean
  totals: { expected: number; implemented: number; missing: number; extra: number; duplicates: number }
  modules: Array<{ id: string; name: string; expected: number; implemented: number; missing: string[] }>
  extra: string[]
  duplicates: string[]
  nameMismatches: Array<{ id: string; todo: string; registered: string }>
  oversizedSchemas: Array<{ id: string; bytes: number }>
  /** Strict only: module-level count and ID problems. */
  moduleIssues: Array<{ id: string; message: string }>
  /** Strict only: permissive or empty schemas. */
  schemaIssues: Array<{ id: string; severity: 'error' | 'warning'; message: string }>
  errors: string[]
  warnings: string[]
  loadMs: number
}

const OVERSIZED_BYTES = 4096

type JsonObj = Record<string, unknown>
const isEmptySchema = (s: JsonObj): boolean => !('type' in s) && !('properties' in s) && !('anyOf' in s) && !('oneOf' in s) && !('$ref' in s) && !('enum' in s) && !('const' in s)

/** Strict-only rules. The registry already rejects bad IDs, prefixes, empty names and descriptions, and missing effects. */
function strictChecks(
  todo: TodoCatalog,
  descriptors: readonly ModuleDescriptor[],
  registry: Registry | undefined,
): Pick<CheckReport, 'moduleIssues' | 'schemaIssues'> {
  const moduleIssues: CheckReport['moduleIssues'] = []
  const schemaIssues: CheckReport['schemaIssues'] = []
  const expected = new Map(todo.modules.map((m) => [m.id, m.actions.length]))
  const seen = new Set<string>()
  for (const m of descriptors) {
    seen.add(m.id)
    const want = expected.get(m.id)
    if (want === undefined) moduleIssues.push({ id: m.id, message: `${m.id} is not a module in TODO.md` })
    else if ((m.actions ?? []).length !== want) moduleIssues.push({ id: m.id, message: `${m.id} has ${(m.actions ?? []).length} actions (expected ${want})` })
  }
  for (const id of expected.keys()) if (!seen.has(id)) moduleIssues.push({ id, message: `${id} has no module` })
  if (registry) {
    for (const s of registry.list()) {
      const d = registry.get(s.id)?.description
      if (!d) continue
      const out = d.outputSchema as JsonObj
      if (isEmptySchema(out)) schemaIssues.push({ id: s.id, severity: 'error', message: `${s.id} output schema is permissive` })
      const props = (d.inputSchema as { properties?: JsonObj }).properties ?? {}
      if (Object.keys(props).length === 0) {
        const mutating = s.effects.some((e) => e !== 'read')
        schemaIssues.push({ id: s.id, severity: mutating ? 'error' : 'warning', message: `${s.id} input schema has no fields${mutating ? ' on a mutating action' : ''}` })
      }
    }
  }
  return { moduleIssues, schemaIssues }
}

export function compareCatalog(todo: TodoCatalog, descriptors: readonly ModuleDescriptor[], mode: CheckMode): CheckReport {
  const errors: string[] = []
  const warnings: string[] = []
  const counts = new Map<string, number>()
  const names = new Map<string, string>()
  for (const m of descriptors) {
    for (const a of m.actions ?? []) {
      counts.set(a.id, (counts.get(a.id) ?? 0) + 1)
      names.set(a.id, a.name)
    }
  }
  const duplicates = [...counts].filter(([, n]) => n > 1).map(([id]) => id).sort()
  const registered = [...counts.keys()].sort()
  const extra = registered.filter((id) => !todo.byId.has(id))

  const oversizedSchemas: CheckReport['oversizedSchemas'] = []
  let registry: Registry | undefined
  try {
    registry = createRegistry(descriptors)
    for (const s of registry.list()) {
      const bytes = registry.get(s.id)?.fullSchemaBytes ?? 0
      if (bytes > OVERSIZED_BYTES) oversizedSchemas.push({ id: s.id, bytes })
    }
  } catch (e) {
    if (e instanceof RegistryError) errors.push(...e.problems.map((p) => `registry: ${[p.file, p.actionId ?? p.moduleId].filter(Boolean).join(' ')}: ${p.message}`))
    else throw e
  }

  const nameMismatches: CheckReport['nameMismatches'] = []
  const modules = todo.modules.map((m) => {
    const missing = m.actions.filter((a) => !counts.has(a.id)).map((a) => a.id)
    for (const a of m.actions) {
      const reg = names.get(a.id)
      if (reg !== undefined && reg !== a.name) nameMismatches.push({ id: a.id, todo: a.name, registered: reg })
    }
    return { id: m.id, name: m.name, expected: m.actions.length, implemented: m.actions.length - missing.length, missing }
  })
  const missingTotal = modules.reduce((n, m) => n + m.missing.length, 0)

  if (duplicates.length) errors.push(`duplicate action IDs: ${duplicates.join(', ')}`)
  if (extra.length) errors.push(`IDs not in TODO.md: ${extra.join(', ')}`)
  if (mode === 'strict') {
    if (missingTotal) errors.push(`${missingTotal} IDs from TODO.md are not registered`)
    if (nameMismatches.length) errors.push(`${nameMismatches.length} action names differ from TODO.md`)
  } else {
    if (missingTotal) warnings.push(`${missingTotal} IDs from TODO.md are not registered yet (partial mode)`)
    if (nameMismatches.length) warnings.push(`${nameMismatches.length} action names differ from TODO.md`)
  }
  const { moduleIssues, schemaIssues } = strictChecks(todo, descriptors, registry)
  for (const i of moduleIssues) (mode === 'strict' ? errors : warnings).push(i.message)
  for (const i of schemaIssues) (mode === 'strict' && i.severity === 'error' ? errors : warnings).push(i.message)
  for (const o of oversizedSchemas) warnings.push(`${o.id} full schema is ${o.bytes} bytes (> ${OVERSIZED_BYTES})`)

  return {
    mode,
    ok: errors.length === 0,
    totals: { expected: todo.actions.length, implemented: todo.actions.length - missingTotal, missing: missingTotal, extra: extra.length, duplicates: duplicates.length },
    modules,
    extra,
    duplicates,
    nameMismatches,
    oversizedSchemas,
    moduleIssues: mode === 'strict' ? moduleIssues : [],
    schemaIssues: mode === 'strict' ? schemaIssues : [],
    errors,
    warnings,
    loadMs: 0,
  }
}

export function formatReport(r: CheckReport): string {
  const lines = [`catalog:check (${r.mode} mode)`]
  for (const m of r.modules) lines.push(`${m.id} ${m.name.padEnd(28)} ${m.implemented}/${m.expected}`)
  lines.push(`${r.totals.implemented}/${r.totals.expected} implemented`)
  if (r.mode === 'strict') for (const m of r.modules) if (m.missing.length) lines.push(`missing in ${m.id}: ${m.missing.join(', ')}`)
  for (const n of r.nameMismatches) lines.push(`name mismatch ${n.id}: TODO.md "${n.todo}" vs registered "${n.registered}"`)
  for (const w of r.warnings) lines.push(`warning: ${w}`)
  for (const e of r.errors) lines.push(`error: ${e}`)
  lines.push(r.ok ? 'catalog:check passed' : 'catalog:check FAILED')
  return lines.join('\n')
}

export interface CheckIo {
  out(s: string): void
  err(s: string): void
  loadDescriptors?: (opts: LoadOptions) => Promise<ModuleDescriptor[]>
  readTodo?: (path?: string) => TodoCatalog
}

/** Exit codes: 0 passed, 1 check failed, 2 usage or input error. */
export async function runCatalogCheck(argv: string[], io: CheckIo): Promise<0 | 1 | 2> {
  let mode: CheckMode = 'partial'
  let json = false
  let dir: string | undefined
  let todoPath: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--strict') mode = 'strict'
    else if (a === '--json') json = true
    else if (a === '--dir' || a === '--todo') {
      const v = argv[++i]
      if (!v) {
        io.err(`${a} needs a value`)
        return 2
      }
      if (a === '--dir') dir = v
      else todoPath = v
    } else {
      io.err(`unknown argument: ${a}\nusage: catalog:check [--strict] [--json] [--dir <path>] [--todo <path>]`)
      return 2
    }
  }
  let todo: TodoCatalog
  try {
    todo = (io.readTodo ?? readTodoCatalog)(todoPath)
  } catch (e) {
    io.err(e instanceof TodoCatalogError || e instanceof Error ? e.message : String(e))
    return 2
  }
  const t0 = performance.now()
  let descriptors: ModuleDescriptor[]
  try {
    descriptors = await (io.loadDescriptors ?? loadDescriptors)(dir ? { dir: dir.endsWith('/') ? dir : `${dir}/` } : {})
  } catch (e) {
    if (e instanceof RegistryError && dir === undefined) {
      const report = { ...compareCatalog(todo, [], mode), ok: false }
      report.errors.push(e.message)
      io.out(json ? JSON.stringify(report) : formatReport(report))
      return 1
    }
    io.err(e instanceof Error ? e.message : String(e))
    return 2
  }
  const report = compareCatalog(todo, descriptors, mode)
  report.loadMs = Math.round(performance.now() - t0)
  io.out(json ? JSON.stringify(report) : formatReport(report))
  return report.ok ? 0 : 1
}


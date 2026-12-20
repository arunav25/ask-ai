import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EVAL_LABEL, type Scenario } from './schema.js'

/** Ids of the derived plan steps that code expands. A plan may name them. */
const DERIVED_STEP_IDS: ReadonlySet<string> = new Set(['D01', 'D02'])

export interface CoverageMinimums {
  total: number
  heldout: number
  perCaseType: number
  perModulePrimary: number
  perModuleTypes: number
}
export const DEFAULT_MINIMUMS: CoverageMinimums = { total: 100, heldout: 20, perCaseType: 10, perModulePrimary: 2, perModuleTypes: 2 }

export interface Coverage {
  label: typeof EVAL_LABEL
  total: number
  heldout: number
  caseTypes: Record<string, number>
  modules: Record<string, { primary: number; caseTypes: string[] }>
  matrix: Record<string, Record<string, number>>
  problems: string[]
}

const hasExpectation = (s: Scenario): boolean => s.expectedActions.length > 0 || s.expectedResult.length > 0
const hasStateOrForbidden = (s: Scenario): boolean => s.stateAssertions.length > 0 || s.forbiddenEffects.length > 0

/**
 * Modules by case types. `problems` is empty only when every module and case type is covered,
 * the minimums hold, ids are unique and every action id exists in the registry.
 */
export function computeCoverage(list: readonly Scenario[], o: { registryActionIds: ReadonlySet<string>; moduleIds: readonly string[]; caseTypes: readonly string[]; min?: CoverageMinimums }): Coverage {
  const min = o.min ?? DEFAULT_MINIMUMS
  const problems: string[] = []
  const caseTypes: Record<string, number> = Object.fromEntries(o.caseTypes.map((c) => [c, 0]))
  const modules: Coverage['modules'] = Object.fromEntries(o.moduleIds.map((m) => [m, { primary: 0, caseTypes: [] }]))
  const matrix: Coverage['matrix'] = Object.fromEntries(o.moduleIds.map((m) => [m, Object.fromEntries(o.caseTypes.map((c) => [c, 0]))]))
  const ids = new Set<string>()

  for (const s of list) {
    if (ids.has(s.id)) problems.push(`duplicate scenario id ${s.id}`)
    ids.add(s.id)
    if (!(s.caseType in caseTypes)) problems.push(`${s.id}: unknown case type ${s.caseType}`)
    else caseTypes[s.caseType]!++
    if (!s.caseType.startsWith(s.id.split('-')[1]!)) problems.push(`${s.id}: id does not match case type ${s.caseType}`)
    s.modules.forEach((m, i) => {
      const mod = modules[m]
      if (!mod) return void problems.push(`${s.id}: unknown module ${m}`)
      if (i === 0) mod.primary++
      if (!mod.caseTypes.includes(s.caseType)) mod.caseTypes.push(s.caseType)
      if (matrix[m] && s.caseType in (matrix[m] as object)) matrix[m]![s.caseType]!++
    })
    const actionIds = [
      ...s.expectedActions.flatMap((e) => [...e.groups, ...(e.alternatives ?? []).flat()].flatMap((g) => g.invocations.map((i) => i.actionId))),
      ...s.turns.flatMap((t) => ((t.plan.steps ?? []) as Array<{ actionId?: string }>).map((x) => x.actionId ?? '')),
      ...s.stateAssertions.flatMap((a) => (a.kind === 'readback' ? [a.actionId] : [])),
      ...(s.faults ?? []).flatMap((f) => (f.actionId ? [f.actionId] : [])),
    ]
    // Derived steps (D01, D02) are expanded by code and are not catalog actions.
    for (const a of new Set(actionIds)) if (!o.registryActionIds.has(a) && !DERIVED_STEP_IDS.has(a)) problems.push(`${s.id}: unknown action id ${a}`)
    if (!hasExpectation(s)) problems.push(`${s.id}: no action or result expectation`)
    if (!hasStateOrForbidden(s)) problems.push(`${s.id}: no state or forbidden-effect assertion`)
    if (s.kinds.includes('near_miss') && s.forbiddenEffects.length === 0) problems.push(`${s.id}: near-miss without a forbidden effect`)
    if (s.pairedWith && !list.some((x) => x.id === s.pairedWith)) problems.push(`${s.id}: pairedWith ${s.pairedWith} does not exist`)
  }
  for (const m of o.moduleIds) {
    const c = modules[m]!
    if (c.primary < min.perModulePrimary) problems.push(`module ${m}: ${c.primary} primary scenarios, need ${min.perModulePrimary}`)
    if (c.caseTypes.length < min.perModuleTypes) problems.push(`module ${m}: ${c.caseTypes.length} case types, need ${min.perModuleTypes}`)
    if (c.primary === 0 && c.caseTypes.length === 0) problems.push(`module ${m}: missing`)
  }
  for (const c of o.caseTypes) if (caseTypes[c]! < min.perCaseType) problems.push(`case type ${c}: ${caseTypes[c]} scenarios, need ${min.perCaseType}`)
  const heldout = list.filter((s) => s.split === 'heldout').length
  if (list.length < min.total) problems.push(`${list.length} scenarios, need ${min.total}`)
  if (heldout < min.heldout) problems.push(`${heldout} held-out scenarios, need ${min.heldout}`)
  return { label: EVAL_LABEL, total: list.length, heldout, caseTypes, modules, matrix, problems }
}

export function renderCoverageMarkdown(c: Coverage, caseTypes: readonly string[]): string {
  const head = `| Module | Primary | ${caseTypes.join(' | ')} |\n| --- | ---: | ${caseTypes.map(() => '---:').join(' | ')} |`
  const rows = Object.keys(c.modules).sort().map((m) => `| ${m} | ${c.modules[m]!.primary} | ${caseTypes.map((t) => c.matrix[m]![t]).join(' | ')} |`)
  return `# Evaluation coverage\n\n**${c.label}**\n\nScenarios: ${c.total} (held-out ${c.heldout}). Modules: ${Object.keys(c.modules).length}. Case types: ${caseTypes.length}.\n\n${head}\n${rows.join('\n')}\n\n## Problems\n\n${c.problems.length ? c.problems.map((p) => `- ${p}`).join('\n') : 'None.'}\n`
}

export function writeCoverage(dir: string, c: Coverage, caseTypes: readonly string[]): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'coverage.json'), `${JSON.stringify(c, null, 2)}\n`)
  writeFileSync(join(dir, 'coverage.md'), renderCoverageMarkdown(c, caseTypes))
}

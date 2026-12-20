import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Registry } from '../registry/index.js'
import { type Coverage, computeCoverage } from './coverage.js'
import { evalRegistry } from './harness.js'
import { readCaseTypes, readModuleIds } from './loader.js'
import { MUTATIONS, MUTATION_CATEGORY, type EvalMutation, applyMutation } from './mutations.js'
import { type RunOptions, type ScenarioResult, runScenario } from './runner.js'
import { type EvalSummary, renderSummaryMarkdown, summarize } from './report.js'
import type { Scenario } from './schema.js'

export const coverageOf = (scenarios: Scenario[], registry: Registry): { coverage: Coverage; caseTypes: string[] } => {
  const caseTypes = readCaseTypes()
  const registryActionIds = new Set(registry.list().map((a) => a.id))
  return { coverage: computeCoverage(scenarios, { registryActionIds, moduleIds: readModuleIds(), caseTypes }), caseTypes }
}

/** Each scenario runs in its own fresh data dir, one after the other. */
export async function runDataset(list: Scenario[], o: RunOptions): Promise<{ summary: EvalSummary; results: ScenarioResult[] }> {
  const registry = await evalRegistry()
  const results: ScenarioResult[] = []
  for (const s of list) results.push(await runScenario(s, o, registry))
  return { summary: summarize(list, results, o.revision), results }
}

export function writeSummary(dir: string, summary: EvalSummary): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
  writeFileSync(join(dir, 'summary.md'), renderSummaryMarkdown(summary))
}

export interface MutationOutcome {
  mutation: EvalMutation
  scenarioId?: string
  caught: boolean
  failedAssertions: string[]
  skipped?: string
}

/**
 * Plants each wrong result in the first scenario it applies to and checks that the runner reports it.
 * A mutation that finds no scenario, or that no assertion catches, is `caught: false`.
 */
export async function runMutationCheck(list: Scenario[], revision: number, only?: EvalMutation[]): Promise<MutationOutcome[]> {
  const registry = await evalRegistry()
  const out: MutationOutcome[] = []
  for (const m of only ?? MUTATIONS) {
    const target = list.filter((s) => s.split === 'dev').find((s) => !('skipped' in applyMutation(s, m, registry)))
    if (!target) {
      out.push({ mutation: m, caught: false, failedAssertions: [], skipped: 'no applicable scenario' })
      continue
    }
    const r = await runScenario(target, { revision, mutate: m }, registry)
    const failed = r.assertions.filter((a) => !a.ok)
    out.push({ mutation: m, scenarioId: target.id, caught: failed.some((a) => MUTATION_CATEGORY[m].includes(a.category)), failedAssertions: failed.map((a) => `${a.category}:${a.id}`) })
  }
  return out
}

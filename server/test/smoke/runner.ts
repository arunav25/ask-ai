import type { Registry } from '../../src/registry/index.js'
import type { Override } from './overrides.js'
import { type Template } from './harness.js'
import { type CaseResult, runCase } from './runCase.js'

export interface SmokeDeps {
  registry: Registry
  template: Template
  overrides?: Readonly<Record<string, Override>>
  /** Developer filter: an ID or ID prefix. Disables the completeness rule. */
  only?: string
  expected?: number
}

export interface SmokeOutcome {
  results: CaseResult[]
  failures: string[]
  exitCode: 0 | 1
}

/** Runs every registered handler. Never calls process.exit: the caller decides. */
export async function runSmoke(d: SmokeDeps): Promise<SmokeOutcome> {
  const ids = d.registry.list().map((s) => s.id).filter((id) => !d.only || id.startsWith(d.only))
  const results: CaseResult[] = []
  for (const id of ids) results.push(await runCase(d.registry, d.registry.get(id)!, d.template, d.overrides?.[id]))
  return { results, ...evaluate(results, d) }
}

export function evaluate(results: readonly CaseResult[], d: Pick<SmokeDeps, 'only' | 'expected'>): { failures: string[]; exitCode: 0 | 1 } {
  const failures = results.filter((r) => r.status === 'fail').map((r) => `${r.id} failed: ${r.failedRule}`)
  const expected = d.expected ?? 500
  if (!d.only && results.length !== expected) failures.push(`expected ${expected} results, got ${results.length}`)
  return { failures, exitCode: failures.length ? 1 : 0 }
}

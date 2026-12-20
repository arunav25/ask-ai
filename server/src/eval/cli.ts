import { join } from 'node:path'
import { liveGate } from '../bench/gate.js'
import { parseLiveArgs } from '../bench/live/args.js'
import { runLiveEval } from '../bench/live/evalRun.js'
import type { LiveDeps } from '../bench/live/exec.js'
import { UsageError, confineOut, parseArgs } from './args.js'
import { coverageOf, runDataset, runMutationCheck, writeSummary } from './dataset.js'
import { evalRegistry } from './harness.js'
import { REPO_ROOT, loadDataset } from './loader.js'
import { renderCoverageMarkdown, writeCoverage } from './coverage.js'
import { fmtRatio } from './scoring.js'
import { EVAL_LABEL } from './schema.js'

export interface Io {
  out(s: string): void
  err(s: string): void
}

/** `npm run eval`. Exit codes: 0 all pass, 1 a scenario failed or coverage broke, 2 bad usage, 3 a seeded wrong result went unseen. */
export async function runEval(argv: string[], io: Io, env: NodeJS.ProcessEnv = process.env, deps: LiveDeps = {}): Promise<number> {
  try {
    const gate = liveGate(argv, env)
    if (!gate.ok) {
      io.err(gate.message)
      return gate.exit
    }
    if (gate.provider !== 'mock') {
      const args = parseLiveArgs(argv, 'eval', deps.now?.())
      return await runLiveEval({ args, argv, env, io, ds: loadDataset(), deps: { repoRoot: REPO_ROOT, ...deps } })
    }
    const a = parseArgs(argv)
    const outDir = a.out ? confineOut(a.out, REPO_ROOT) : undefined
    const ds = loadDataset()
    const registry = await evalRegistry()
    const { coverage, caseTypes } = coverageOf(ds.scenarios, registry)
    io.out(EVAL_LABEL)
    if (coverage.problems.length) {
      io.err(`coverage problems:\n${coverage.problems.map((p) => `  - ${p}`).join('\n')}`)
      return 1
    }
    if (outDir) writeCoverage(outDir, coverage, caseTypes)

    if (a.seedWrong) {
      const res = await runMutationCheck(ds.scenarios, ds.revision, a.seedWrong)
      for (const r of res) io.out(`seeded wrong result ${r.mutation}: ${r.caught ? 'caught' : 'NOT CAUGHT'}${r.scenarioId ? ` in ${r.scenarioId}` : ''}${r.skipped ? ` (${r.skipped})` : ''}`)
      if (res.some((r) => !r.caught)) return 3
      io.out('every seeded wrong result was reported as a failure; this run exits 1 by design')
      return 1
    }

    let list = ds.scenarios.filter((s) => a.split === 'all' || s.split === a.split)
    if (a.ids) {
      const unknown = a.ids.filter((id) => !ds.scenarios.some((s) => s.id === id))
      if (unknown.length) throw new UsageError(`unknown scenario ids: ${unknown.join(', ')}`)
      list = list.filter((s) => a.ids!.includes(s.id))
    }
    if (a.caseType) list = list.filter((s) => s.caseType === a.caseType)
    if (list.length === 0) throw new UsageError('no scenario matches the selection')

    const compact = !!outDir && outDir.includes(join('docs', 'evidence'))
    const { summary } = await runDataset(list, { revision: ds.revision, timeoutMs: a.timeoutMs, outDir, compact })
    if (outDir) writeSummary(outDir, summary)
    const m = summary.measures
    io.out(`provider: mock  dataset ${summary.datasetVersion} revision ${summary.revision}`)
    io.out(`scenarios: ${summary.counts.total} (pass ${summary.counts.pass}, fail ${summary.counts.fail}, error ${summary.counts.error})`)
    io.out(`selection: ${fmtRatio(m.selection)}`)
    io.out(`parameters: ${fmtRatio(m.parameters)}`)
    io.out(`task success: ${fmtRatio(m.taskSuccess)}`)
    io.out(`final state: ${fmtRatio(m.finalState)}`)
    io.out(`unconfirmed sensitive mutations: ${m.unconfirmedSensitiveMutations}`)
    io.out('latency: unmeasured')
    io.out('cost: unmeasured')
    for (const r of summary.results.filter((x) => x.status !== 'pass')) io.err(`${r.status.toUpperCase()} ${r.id}: ${r.failed.join(', ')}`)
    return summary.counts.fail + summary.counts.error > 0 ? 1 : 0
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`usage error: ${e.message}`)
      return 2
    }
    throw e
  }
}

/** `npm run eval:coverage`. Exit 1 when a module, a case type or a minimum is missing. */
export async function runEvalCoverage(argv: string[], io: Io): Promise<number> {
  try {
    const a = parseArgs(argv)
    const ds = loadDataset()
    const { coverage, caseTypes } = coverageOf(ds.scenarios, await evalRegistry())
    if (a.out) writeCoverage(confineOut(a.out, REPO_ROOT), coverage, caseTypes)
    io.out(renderCoverageMarkdown(coverage, caseTypes))
    return coverage.problems.length ? 1 : 0
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`usage error: ${e.message}`)
      return 2
    }
    throw e
  }
}

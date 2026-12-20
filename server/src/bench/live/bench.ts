import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { UsageError } from '../../eval/args.js'
import type { Io } from '../../eval/cli.js'
import { evalRegistry } from '../../eval/harness.js'
import type { Dataset } from '../../eval/loader.js'
import { runScenario } from '../../eval/runner.js'
import type { Scenario } from '../../eval/schema.js'
import { normalizeTrace } from '../../eval/trace.js'
import { collectMeta, readTraces } from '../report.js'
import { PATH_ENV, traceFile } from '../runner.js'
import type { TargetsFile } from '../targets.js'
import type { LiveArgs } from './args.js'
import { type LiveDeps, executeLive } from './exec.js'
import { classifyInfra } from './infra.js'
import { writeJsonAtomic } from './manifest.js'
import { buildLiveReport, renderLiveMarkdown } from './report.js'
import { selectSmoke } from './smoke.js'
import { toLiveTrace } from './trace.js'

/** The scenarios a live run covers: the smoke subset when asked, then split, ids and case type, as in the mock run. */
export function selectLive(ds: Dataset, a: Pick<LiveArgs, 'subset' | 'split' | 'ids' | 'caseType'>): Scenario[] {
  let list = a.subset === 'smoke' ? selectSmoke(ds.scenarios) : ds.scenarios
  list = list.filter((s) => a.split === 'all' || s.split === a.split)
  if (a.ids) {
    const unknown = a.ids.filter((id) => !ds.scenarios.some((s) => s.id === id))
    if (unknown.length) throw new UsageError(`unknown scenario ids: ${unknown.join(', ')}`)
    list = list.filter((s) => a.ids!.includes(s.id))
  }
  if (a.caseType) list = list.filter((s) => s.caseType === a.caseType)
  if (list.length === 0) throw new UsageError('no scenario matches the selection')
  return list
}

/** `npm run bench -- --provider gemini|openai|anthropic ...`, after the gate. Returns the exit code. */
export async function runLiveBench(o: {
  args: LiveArgs
  argv: string[]
  env: NodeJS.ProcessEnv
  io: Io
  ds: Dataset
  targets: TargetsFile
  targetsPath: string
  smoke: { passed: number; total: number } | null
  deps: LiveDeps
}): Promise<number> {
  const { args: a, io } = o
  const list = selectLive(o.ds, a)
  const registry = await evalRegistry()
  const command = `npm run bench -- ${o.argv.filter((x) => x !== '--').join(' ')}`.trim()
  const repoRoot = o.deps.repoRoot ?? process.cwd()
  return executeLive({
    kind: 'bench',
    args: a,
    env: o.env,
    deps: o.deps,
    io,
    ds: o.ds,
    list,
    paths: ['baseline', 'improved'],
    command,
    seedNote: 'best effort: the dataset fixes clocks and ids; providers may ignore a sampling seed',
    fileFor: (dir, path, s, rep) => traceFile(dir, path, s.id, rep),
    async runOne(job, ctx) {
      const { live, stats } = ctx.bootFor()
      const beforeTurn = async (_s: Scenario, i: number): Promise<void> => {
        stats.turn = i
      }
      const r = await runScenario(job.scenario, { revision: o.ds.revision, timeoutMs: a.timeoutMs, env: PATH_ENV[job.path], live, beforeTurn }, registry)
      const timedOut = r.status === 'error' && /^timeout after/.test(r.errorReason ?? '')
      const infraKind = classifyInfra({
        status: r.status === 'pass' ? 'pass' : 'fail',
        failedCodes: r.llm?.failedCodes ?? [],
        quotaStopped: stats.quotaHit,
        timedOut,
        inFlightAtTimeout: stats.inFlight > 0,
      })
      const t = toLiveTrace(job.scenario, r, job.path, job.rep, { timeoutMs: a.timeoutMs, pricing: ctx.cfg.pricing, provider: a.provider, model: ctx.cfg.model, queueWaitMs: stats.queueWaitMs, infraKind })
      return { record: { ...t, eval: normalizeTrace(t.eval) }, spendMicros: t.costMicros, calls: t.usage.calls, infra: infraKind !== null }
    },
    finish({ dir, manifest, result, spend, warnings, end, resume, cfg }) {
      const meta = {
        ...collectMeta({ repoRoot, datasetVersion: o.ds.datasetVersion, datasetRevision: o.ds.revision, targetsFile: o.targetsPath, reps: a.reps, timeoutMs: a.timeoutMs, pricing: cfg.pricing, command }),
        gitSha: manifest.gitSha,
        model: cfg.model,
        concurrency: a.concurrency,
        region: 'unknown (provider-managed endpoint)',
        timingNote: 'wall-clock including model time, from one host',
      }
      const report = buildLiveReport({ traces: readTraces(dir), spend, meta, manifest, targets: o.targets, smoke: o.smoke, partial: result.partial, resumeCommand: resume, args: a, end, warnings })
      mkdirSync(dir, { recursive: true })
      writeJsonAtomic(join(dir, 'report.json'), report)
      writeFileSync(join(dir, 'report.md'), renderLiveMarkdown(report))
      for (const p of ['baseline', 'improved'] as const) {
        const s = report.results.paths[p]
        io.out(`${p}: ${s.scenarios} scenarios, pass ${s.counts.pass}, fail ${s.counts.fail}, error ${s.counts.error}, timeout ${s.counts.timeout}`)
      }
      io.out(`infra failures: ${report.infra.total} (left out of quality rates, cost included)`)
      io.out(`spend: $${(report.spend.totalMicros / 1e6).toFixed(6)} of $${a.budgetUsd} (priced at list rates)`)
      io.out(`missed targets: ${report.results.missedTargets.length ? report.results.missedTargets.join(', ') : 'none'}`)
      io.out(`report: ${relative(repoRoot, join(dir, 'report.md'))}`)
      return 0
    },
  })
}

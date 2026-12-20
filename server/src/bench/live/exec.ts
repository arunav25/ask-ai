import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { UsageError } from '../../eval/args.js'
import type { Dataset } from '../../eval/loader.js'
import { type LiveBoot } from '../../eval/harness.js'
import type { Scenario } from '../../eval/schema.js'
import type { Scheduler } from '../../llm/scheduler.js'
import type { LlmProvider } from '../../llm/types.js'
import type { Io } from '../../eval/cli.js'
import type { PathName } from '../types.js'
import { type LiveArgs, type LiveKind, confineLive } from './args.js'
import { createBudget } from './budget.js'
import { type LiveConfig, buildLiveConfig } from './config.js'
import { describeEstimate, estimateCalls } from './estimate.js'
import { type ScenarioStats, createRunGuard, newStats } from './guard.js'
import { type RunManifest, type SpendRow, checkResume, isNonEmptyDir, readJson, readSpend, removeStaleTemp, writeJsonAtomic } from './manifest.js'
import { type JobOutcome, type LiveJob, type LiveRunResult, runLive } from './run.js'
import { PARTIAL_TEXT } from './report.js'

/** Seams for tests. The CLIs pass none of these. */
export interface LiveDeps {
  /** Where docs/evidence/<kind>-live/ lives. Defaults to the repository root. */
  repoRoot?: string
  /** Replaces the provider built from the environment. Tests pass a fake. */
  provider?: LlmProvider
  /** Clock and sleep for the rate limiter, the pause and the retry backoff. */
  scheduler?: Scheduler
  now?: () => Date
}

export interface LiveContext {
  dir: string
  manifest: RunManifest
  cfg: LiveConfig
  /** Builds the app options of one scenario run, with its own measurements. */
  bootFor(): { live: LiveBoot; stats: ScenarioStats }
}

const git = (cwd: string): string => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'n/a'
  }
}

/** The command that continues a stopped run the next day. Only flags that change the selection or the limits. */
export function resumeCommand(kind: LiveKind, a: LiveArgs): string {
  const parts = [`npm run ${kind} -- --provider ${a.provider} --budget-usd ${a.budgetUsd} --resume ${a.label}`]
  if (a.subset) parts.push(`--subset ${a.subset}`)
  if (a.split !== 'all') parts.push(`--split ${a.split}`)
  if (a.ids) parts.push(`--ids ${a.ids.join(',')}`)
  if (a.caseType) parts.push(`--case-type ${a.caseType}`)
  if (a.reps !== 1) parts.push(`--reps ${a.reps}`)
  parts.push(`--concurrency ${a.concurrency}`)
  if (a.maxRpm) parts.push(`--max-rpm ${a.maxRpm}`)
  return parts.join(' ')
}

/**
 * The part of a live run that bench and eval share: output folder, config, resume checks, estimate, manifest,
 * the worker pool with its budget and quota guard. `finish` writes the report from the files on disk, also after a stop or an error.
 */
export async function executeLive(o: {
  kind: LiveKind
  args: LiveArgs
  env: NodeJS.ProcessEnv
  deps: LiveDeps
  io: Io
  ds: Dataset
  list: Scenario[]
  paths: PathName[]
  command: string
  seedNote: string
  fileFor: (dir: string, path: PathName, s: Scenario, rep: number) => string
  runOne: (job: LiveJob, ctx: LiveContext) => Promise<JobOutcome>
  finish: (x: { dir: string; manifest: RunManifest; result: LiveRunResult; spend: SpendRow[]; warnings: string[]; end: string; resume: string; cfg: LiveConfig }) => number
}): Promise<number> {
  const { args: a, io } = o
  const root = o.deps.repoRoot ?? process.cwd()
  const dir = confineLive(o.kind, a.label, root)
  const cfg = buildLiveConfig(a.provider, o.env, o.deps.provider)
  const manifestBase = {
    version: 1 as const,
    kind: o.kind,
    provider: a.provider,
    model: cfg.model,
    pricing: cfg.pricing,
    datasetVersion: o.ds.datasetVersion,
    datasetRevision: o.ds.revision,
    selection: o.list.map((s) => s.id),
    paths: o.paths,
    reps: a.reps,
    timeoutMs: a.timeoutMs,
    seedNote: o.seedNote,
  }
  const gitSha = git(root)
  const warnings: string[] = []
  let manifest: RunManifest
  if (a.resume) {
    const prior = readJson<RunManifest>(join(dir, 'run.json'))
    if (!prior) throw new UsageError(`--resume ${a.label}: no run.json in ${o.kind}-live/${a.label}/`)
    const bad = checkResume(prior, manifestBase)
    if (bad) throw new UsageError(`--resume ${a.label}: ${bad}`)
    if (prior.gitSha !== gitSha) warnings.push(`The code changed between segments of this run (git ${prior.gitSha} then ${gitSha}).`)
    removeStaleTemp(dir)
    manifest = prior
  } else {
    if (isNonEmptyDir(dir)) throw new UsageError(`${o.kind}-live/${a.label}/ already has files. Use --resume ${a.label} to continue it, or a new --label.`)
    manifest = { ...manifestBase, gitSha, command: o.command, startedAt: (o.deps.now?.() ?? new Date()).toISOString() }
  }

  io.out('LIVE BENCHMARK')
  io.out(`provider ${a.provider}, model ${cfg.model}, priced at list rates (${cfg.pricing.source}, as of ${cfg.pricing.asOf}), budget $${a.budgetUsd}, concurrency ${a.concurrency}, max-rpm ${a.maxRpm ?? 'unlimited'}`)
  const est = await estimateCalls(o.list, o.paths, a.reps, o.ds.revision)
  for (const line of describeEstimate(est, a.maxRpm)) io.out(line)

  writeJsonAtomic(join(dir, 'run.json'), manifest)
  const prior = readSpend(dir)
  const guard = createRunGuard({ maxRpm: a.maxRpm, scheduler: o.deps.scheduler })
  const budget = createBudget({ budgetMicros: Math.round(a.budgetUsd * 1e6), priorMicros: prior.reduce((n, r) => n + r.micros, 0), priorLargestMicros: Math.max(0, ...prior.map((r) => r.micros)) })
  const ctx: LiveContext = {
    dir,
    manifest,
    cfg,
    bootFor() {
      const stats = newStats()
      return { stats, live: { env: cfg.env, provider: guard.wrap(cfg.provider, stats), scheduler: o.deps.scheduler, gate: guard.gateFor(stats) } }
    },
  }
  // Scenario first, then repetition, then path: both paths see the same provider conditions.
  const jobs: LiveJob[] = o.list.flatMap((s) =>
    Array.from({ length: a.reps }, (_, i) => i + 1).flatMap((rep) => o.paths.map((path) => ({ key: `${path}/${s.id}/${rep}`, path, rep, scenario: s, file: o.fileFor(dir, path, s, rep) }))),
  )
  const resume = resumeCommand(o.kind, a)
  let result: LiveRunResult = { completed: 0, skipped: 0, infra: 0 }
  let code = 0
  try {
    result = await runLive({ dir, jobs, concurrency: a.concurrency, guard, budget, runOne: (j) => o.runOne(j, ctx), onProgress: (l, n, t) => io.out(`[${n}/${t}] ${l}`) })
  } finally {
    // A killed or failed run still leaves a usable report.
    code = o.finish({ dir, manifest, result, spend: readSpend(dir), warnings, end: (o.deps.now?.() ?? new Date()).toISOString(), resume, cfg })
  }
  if (result.partial) {
    io.out(PARTIAL_TEXT[result.partial.reason])
    io.out(result.partial.reason === 'quota' ? 'Continue after the quota resets with:' : 'Raise the budget and continue with:')
    io.out(`resume: ${resume}`)
  }
  return code
}

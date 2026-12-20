import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { UsageError } from '../eval/args.js'
import { REPO_ROOT, loadDataset } from '../eval/loader.js'
import { type Io } from '../eval/cli.js'
import { BENCH_LABEL, type PathName } from './types.js'
import { liveGate } from './gate.js'
import { parseLiveArgs } from './live/args.js'
import { runLiveBench } from './live/bench.js'
import type { LiveDeps } from './live/exec.js'
import { buildReport, collectMeta, readTraces, renderMarkdown } from './report.js'
import { runBench } from './runner.js'
import { TargetsError, loadTargets } from './targets.js'

export const TARGETS_PATH = join(REPO_ROOT, 'docs', 'benchmarks', 'targets.json')
export const LATEST_PATH = join(REPO_ROOT, 'docs', 'benchmarks', 'latest.json')
export const SMOKE_REPORT = join(REPO_ROOT, 'docs', 'evidence', 'smoke-actions', 'report.json')

export interface BenchArgs {
  split: 'all' | 'dev' | 'heldout'
  reps: number
  out: string
  timeoutMs: number
  ids?: string[]
  publish: boolean
}

/** Output may only go under bench-out/ or docs/evidence/bench/. */
export function confineBenchOut(out: string, repoRoot: string): string {
  const abs = resolve(repoRoot, out)
  const ok = ['bench-out', 'docs/evidence/bench'].some((root) => {
    const rel = relative(resolve(repoRoot, root), abs)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
  if (!ok) throw new UsageError(`--out must be inside bench-out/ or docs/evidence/bench/ (got ${out})`)
  return abs
}

export function parseBenchArgs(argv: string[]): BenchArgs {
  const a: BenchArgs = { split: 'all', reps: 1, out: 'bench-out', timeoutMs: 20_000, publish: false }
  const val = (i: number, flag: string): string => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value`)
    return v
  }
  const int = (v: string, flag: string, max: number): number => {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1 || n > max) throw new UsageError(`${flag} must be an integer from 1 to ${max}`)
    return n
  }
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i]!
    if (f === '--') continue
    else if (f === '--provider' || f === '--budget-usd') i++
    else if (f === '--split') {
      const v = val(i++, f)
      if (v !== 'dev' && v !== 'heldout' && v !== 'all') throw new UsageError('--split must be dev, heldout or all')
      a.split = v
    } else if (f === '--reps') a.reps = int(val(i++, f), f, 20)
    else if (f === '--out') a.out = val(i++, f)
    else if (f === '--timeout-ms') a.timeoutMs = int(val(i++, f), f, 600_000)
    else if (f === '--ids') a.ids = val(i++, f).split(',')
    else if (f === '--publish') a.publish = true
    else if (f === '--cache') {
      const v = val(i++, f)
      if (v !== 'cold') throw new UsageError('warm runs are not implemented; only --cache cold')
    } else throw new UsageError(`unknown flag ${f}`)
  }
  return a
}

function readSmoke(): { passed: number; total: number } | null {
  if (!existsSync(SMOKE_REPORT)) return null
  const t = JSON.parse(readFileSync(SMOKE_REPORT, 'utf8')).totals
  return typeof t?.passed === 'number' && typeof t?.expected === 'number' ? { passed: t.passed, total: t.expected } : null
}

/** The gated live path. The gate has passed. Exit: 0 report written (also a partial one), 2 usage, 4 targets file missing or stale. */
async function runLive(argv: string[], io: Io, env: NodeJS.ProcessEnv, deps: LiveDeps): Promise<number> {
  try {
    const args = parseLiveArgs(argv, 'bench', deps.now?.())
    const ds = loadDataset()
    let targets
    try {
      targets = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
    } catch (e) {
      if (e instanceof TargetsError) {
        io.err(e.message)
        return 4
      }
      throw e
    }
    return await runLiveBench({ args, argv, env, io, ds, targets, targetsPath: TARGETS_PATH, smoke: readSmoke(), deps })
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`usage error: ${e.message}`)
      return 2
    }
    throw e
  }
}

/** `npm run bench`. Exit: 0 report written (missed targets do not change it), 1 a harness error, 2 usage or live gate, 4 targets file missing or stale. */
export async function runBenchCli(argv: string[], io: Io, env: NodeJS.ProcessEnv = process.env, deps: LiveDeps = {}): Promise<number> {
  const gate = liveGate(argv, env)
  if (!gate.ok) {
    io.err(gate.message)
    return gate.exit
  }
  if (gate.provider !== 'mock') return runLive(argv, io, env, { repoRoot: REPO_ROOT, ...deps })
  try {
    const a = parseBenchArgs(argv)
    const outDir = confineBenchOut(a.out, REPO_ROOT)
    const ds = loadDataset()
    let targets
    try {
      targets = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
    } catch (e) {
      if (e instanceof TargetsError) {
        io.err(e.message)
        return 4
      }
      throw e
    }
    let list = ds.scenarios.filter((s) => a.split === 'all' || s.split === a.split)
    if (a.ids) {
      const unknown = a.ids.filter((id) => !ds.scenarios.some((s) => s.id === id))
      if (unknown.length) throw new UsageError(`unknown scenario ids: ${unknown.join(', ')}`)
      list = list.filter((s) => a.ids!.includes(s.id))
    }
    if (list.length === 0) throw new UsageError('no scenario matches the selection')
    io.out(BENCH_LABEL)
    rmSync(join(outDir, 'traces'), { recursive: true, force: true })
    const paths: PathName[] = ['baseline', 'improved']
    await runBench(list, { paths, reps: a.reps, timeoutMs: a.timeoutMs, outDir, pricing: targets.pricing, revision: ds.revision })
    const meta = collectMeta({
      repoRoot: REPO_ROOT,
      datasetVersion: ds.datasetVersion,
      datasetRevision: ds.revision,
      targetsFile: TARGETS_PATH,
      reps: a.reps,
      timeoutMs: a.timeoutMs,
      pricing: targets.pricing,
      command: `npm run bench -- ${argv.filter((x) => x !== '--').join(' ')}`.trim(),
    })
    const report = buildReport(readTraces(outDir), meta, targets, readSmoke())
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    writeFileSync(join(outDir, 'report.md'), renderMarkdown(report))
    if (a.publish) writeFileSync(LATEST_PATH, `${JSON.stringify(report, null, 2)}\n`)
    for (const p of paths) {
      const s = report.mock.paths[p]
      io.out(`${p}: ${s.scenarios} scenarios, pass ${s.counts.pass}, fail ${s.counts.fail}, error ${s.counts.error}, timeout ${s.counts.timeout}`)
    }
    io.out(`missed targets: ${report.mock.missedTargets.length ? report.mock.missedTargets.join(', ') : 'none'}`)
    io.out('live: unmeasured')
    io.out(`report: ${relative(REPO_ROOT, join(outDir, 'report.md'))}`)
    return 0
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`usage error: ${e.message}`)
      return 2
    }
    throw e
  }
}

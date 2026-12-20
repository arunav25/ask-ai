import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Io } from '../../eval/cli.js'
import { evalRegistry } from '../../eval/harness.js'
import type { Dataset } from '../../eval/loader.js'
import { fmtRatio } from '../../eval/scoring.js'
import { type ScenarioLlm, type ScenarioResult, runScenario } from '../../eval/runner.js'
import { summarize } from '../../eval/report.js'
import type { InfraKind } from '../types.js'
import { PARTIAL_TEXT } from './report.js'
import type { LiveArgs } from './args.js'
import { type LiveDeps, executeLive } from './exec.js'
import { classifyInfra } from './infra.js'
import { writeJsonAtomic } from './manifest.js'
import { selectLive } from './bench.js'

type Record_ = ScenarioResult & { infraKind?: InfraKind; llm?: ScenarioLlm }

const readRecords = (dir: string): Record_[] => {
  let files: string[] = []
  try {
    files = readdirSync(join(dir, 'traces')).filter((f) => f.endsWith('.json')).sort()
  } catch {
    return []
  }
  return files.map((f) => JSON.parse(readFileSync(join(dir, 'traces', f), 'utf8')) as Record_)
}

/** `npm run eval -- --provider gemini|openai|anthropic ...`, after the gate. Exit 0 all pass, 1 a task failure. */
export async function runLiveEval(o: { args: LiveArgs; argv: string[]; env: NodeJS.ProcessEnv; io: Io; ds: Dataset; deps: LiveDeps }): Promise<number> {
  const { args: a, io } = o
  const list = selectLive(o.ds, a)
  const registry = await evalRegistry()
  const repoRoot = o.deps.repoRoot ?? process.cwd()
  const command = `npm run eval -- ${o.argv.filter((x) => x !== '--').join(' ')}`.trim()
  let taskFailures = 0
  const code = await executeLive({
    kind: 'eval',
    args: { ...a, reps: 1 },
    env: o.env,
    deps: o.deps,
    io,
    ds: o.ds,
    list,
    paths: ['improved'],
    command,
    seedNote: 'best effort: the dataset fixes clocks and ids; providers may ignore a sampling seed',
    fileFor: (dir, _path, s) => join(dir, 'traces', `${s.id}.json`),
    async runOne(job, ctx) {
      const { live, stats } = ctx.bootFor()
      const beforeTurn = async (_s: unknown, i: number): Promise<void> => {
        stats.turn = i
      }
      const r = await runScenario(job.scenario, { revision: o.ds.revision, timeoutMs: a.timeoutMs, live, beforeTurn }, registry)
      const timedOut = r.status === 'error' && /^timeout after/.test(r.errorReason ?? '')
      const infraKind = classifyInfra({ status: r.status === 'pass' ? 'pass' : 'fail', failedCodes: r.llm?.failedCodes ?? [], quotaStopped: stats.quotaHit, timedOut, inFlightAtTimeout: stats.inFlight > 0 })
      const rest = { id: r.id, assertions: r.assertions, errorReason: r.errorReason, trace: r.trace, scores: r.scores, llm: r.llm }
      return { record: { ...rest, status: infraKind ? 'infra' : r.status, ...(infraKind ? { infraKind } : {}) }, spendMicros: r.llm?.costMicros ?? 0, calls: r.llm?.calls ?? 0, infra: infraKind !== null }
    },
    finish({ dir, manifest, result, spend, warnings, end, resume, cfg }) {
      const records = readRecords(dir)
      const infra = records.filter((r) => r.status === ('infra' as string))
      const done = records.filter((r) => r.status !== ('infra' as string))
      const summary = summarize(list, done, o.ds.revision)
      taskFailures = summary.counts.fail + summary.counts.error
      const total = spend.reduce((n, r) => n + r.micros, 0)
      const byKind = (k: InfraKind) => infra.filter((r) => r.infraKind === k).length
      const live = {
        label: 'LIVE EVAL',
        ...(result.partial ? { partial: { reason: result.partial.reason, text: PARTIAL_TEXT[result.partial.reason], resume } } : {}),
        provider: a.provider,
        model: cfg.model,
        pricing: { source: cfg.pricing.source, asOf: cfg.pricing.asOf, note: 'priced at list rates (ASK_AI_PRICE_*); a free-tier project is billed $0' },
        concurrency: a.concurrency,
        maxRpm: a.maxRpm ?? null,
        cache: 'cold: a fresh app and data dir per scenario',
        gitSha: manifest.gitSha,
        command,
        start: manifest.startedAt,
        end,
        warnings,
        summary: { ...summary, label: undefined, provider: undefined, latency: undefined, cost: undefined, tokens: undefined },
        tokens: { status: 'measured', calls: done.reduce((n, r) => n + (r.llm?.calls ?? 0), 0), input: done.reduce((n, r) => n + (r.llm?.usage.input ?? 0), 0), output: done.reduce((n, r) => n + (r.llm?.usage.output ?? 0), 0) },
        spendMicros: total,
        infra: { total: infra.length, quota: byKind('quota'), rate_limited: byKind('rate_limited'), timeout: byKind('timeout'), provider_down: byKind('provider_down'), ids: infra.map((r) => r.id) },
      }
      mkdirSync(dir, { recursive: true })
      writeJsonAtomic(join(dir, 'summary.json'), live)
      const m = summary.measures
      writeFileSync(
        join(dir, 'summary.md'),
        `# Live evaluation summary

**LIVE EVAL**
${result.partial ? `\n**${PARTIAL_TEXT[result.partial.reason]}**\n\nContinue with: \`${resume}\`\n` : ''}
Provider ${a.provider}, model ${cfg.model}. Pricing source ${cfg.pricing.source}, as of ${cfg.pricing.asOf}: priced at list rates (ASK_AI_PRICE_*). A free-tier project is billed $0. Concurrency ${a.concurrency}, max requests per minute ${a.maxRpm ?? 'unlimited'}, cache cold, git ${manifest.gitSha}. Command: \`${command}\`.

- Scenarios: ${summary.counts.total} (pass ${summary.counts.pass}, fail ${summary.counts.fail}, error ${summary.counts.error}), infra failures ${infra.length} (not counted above)
- Selection: ${fmtRatio(m.selection)}
- Parameters: ${fmtRatio(m.parameters)}
- Task success: ${fmtRatio(m.taskSuccess)}
- Final state: ${fmtRatio(m.finalState)}
- Unconfirmed sensitive mutations: ${m.unconfirmedSensitiveMutations}
- Spend, infra included: $${(total / 1e6).toFixed(6)} of $${a.budgetUsd}
- Infra failures: quota ${byKind('quota')}, rate limited ${byKind('rate_limited')}, timeout ${byKind('timeout')}, provider down ${byKind('provider_down')}

## Failures

${summary.results.filter((r) => r.status !== 'pass').map((r) => `- ${r.id}: ${r.status}, ${r.failed.join(', ')}`).join('\n') || 'None.'}
`,
      )
      io.out(`scenarios: ${summary.counts.total} (pass ${summary.counts.pass}, fail ${summary.counts.fail}, error ${summary.counts.error}), infra ${infra.length}`)
      io.out(`task success: ${fmtRatio(m.taskSuccess)}`)
      io.out(`unconfirmed sensitive mutations: ${m.unconfirmedSensitiveMutations}`)
      io.out(`spend: $${(total / 1e6).toFixed(6)} of $${a.budgetUsd} (priced at list rates)`)
      io.out(`summary: ${relative(repoRoot, join(dir, 'summary.md'))}`)
      return 0
    },
  })
  return code === 0 && taskFailures > 0 ? 1 : code
}

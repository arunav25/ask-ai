import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TARGETS_PATH, runBenchCli } from '../../src/bench/cli.js'
import { REPO_ROOT } from '../../src/eval/loader.js'
import type { BenchTrace } from '../../src/bench/types.js'

describe('live runs never reach CI', () => {
  it('no workflow sets the authorization or runs bench or eval with a real provider', () => {
    const dir = join(REPO_ROOT, '.github', 'workflows')
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), 'utf8')
      expect(text, f).not.toContain('ASK_AI_BENCH_LIVE_AUTHORIZED')
      expect(text, f).not.toMatch(/(bench|eval)[^\n]*--provider\s+(gemini|openai|anthropic)/)
      expect(text, f).not.toMatch(/--budget-usd/)
    }
  })
})

describe('targets stay as committed', () => {
  it('targets.json is unchanged on this branch', () => {
    let base = ''
    try {
      base = execFileSync('git', ['rev-parse', 'origin/master:docs/benchmarks/targets.json'], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      return // no origin/master ref here (shallow or detached checkout)
    }
    expect(execFileSync('git', ['hash-object', TARGETS_PATH], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()).toBe(base)
  })
})

describe('mock output is unchanged', () => {
  it('a mock run writes the same traces as the committed evidence, apart from timings, and still says mock', async () => {
    const ids = ['E-direct-001', 'E-multi-005']
    const lines: string[] = []
    const code = await runBenchCli(['--provider', 'mock', '--ids', ids.join(','), '--out', join('bench-out', `t30-${process.pid}`)], { out: (s) => lines.push(s), err: (s) => lines.push(s) }, {})
    expect(code).toBe(0)
    expect(lines).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(lines).toContain('live: unmeasured')
    const run = join(REPO_ROOT, 'bench-out', `t30-${process.pid}`)
    try {
      for (const p of ['baseline', 'improved']) {
        for (const id of ids) {
          const now = JSON.parse(readFileSync(join(run, 'traces', p, `${id}.json`), 'utf8')) as BenchTrace
          const was = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/evidence/bench/traces', p, `${id}.json`), 'utf8')) as BenchTrace
          const strip = (t: BenchTrace) => ({ ...t, timing: undefined })
          expect(Object.keys(now)).toEqual(Object.keys(was))
          expect(strip(now)).toEqual(strip(was))
          expect(now.provider).toBe('mock')
        }
      }
      const md = readFileSync(join(run, 'report.md'), 'utf8')
      expect(md).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
      expect(md).not.toContain('# Live benchmark report')
    } finally {
      rmSync(run, { recursive: true, force: true })
    }
  }, 60_000)
})

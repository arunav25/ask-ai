import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../src/eval/loader.js'
import { readLiveRuns, summarizeLiveReport } from '../../src/http/routes/benchmarksLive.js'
import { type TestApp, startApp, tempDir } from '../helpers.js'

let t: TestApp | undefined
afterEach(async () => {
  await t?.close()
  t = undefined
})

const m = (value: number) => ({ status: 'measured', value })
const path = (num: number) => ({
  scenarios: 2,
  quality: { taskSuccess: { num, den: 2, value: num / 2 } },
  latency: { direct: { first: { p50: m(800), p95: m(1300) } }, complex: { completion: { p50: m(1500), p95: { status: 'unmeasured' } } } },
})
const live = (start: string, model = 'm') => ({
  label: 'LIVE BENCHMARK',
  meta: { provider: 'gemini', model, start },
  results: { paths: { baseline: path(2), improved: path(1) }, missedTargets: ['task_success (improved)'] },
  spend: { totalMicros: 380000, perSuccessMicros: { baseline: m(3000), improved: { status: 'undefined', reason: 'x' } } },
  infra: { total: 0 },
})

function liveDir(runs: Record<string, unknown>, settings: string[] = []): string {
  const dir = tempDir()
  for (const [name, report] of Object.entries(runs)) {
    mkdirSync(join(dir, name))
    writeFileSync(join(dir, name, 'report.json'), typeof report === 'string' ? report : JSON.stringify(report))
    if (settings.includes(name)) writeFileSync(join(dir, name, 'RUN-SETTINGS.md'), '# settings')
  }
  return dir
}

describe('GET /api/benchmarks/live', () => {
  it('summarizes each live run, oldest first, and skips folders that are not live reports', async () => {
    const dir = liveDir({ later: live('2026-12-22T10:00:00Z', 'b'), earlier: live('2026-12-22T09:00:00Z', 'a'), mock: { label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK' }, broken: '{nope' }, ['later'])
    t = await startApp({ benchmarkLiveDir: dir })
    const res = await t.app.inject('/api/benchmarks/live?dir=/etc')
    expect(res.statusCode).toBe(200)
    const runs = res.json().runs
    expect(runs.map((r: { name: string }) => r.name)).toEqual(['earlier', 'later'])
    expect(runs[1]).toMatchObject({ provider: 'gemini', model: 'b', scenarios: 2, spendMicros: 380000, infraFailures: 0, hasRunSettings: true, missedTargets: ['task_success (improved)'] })
    expect(runs[0].hasRunSettings).toBe(false)
    expect(runs[1].paths.improved).toEqual({
      taskSuccess: { num: 1, den: 2 },
      directFirstMs: { p50: m(800), p95: m(1300) },
      complexCompletionMs: { p50: m(1500), p95: { status: 'unmeasured' } },
      perSuccessMicros: { status: 'undefined' },
    })
  })
  it('answers an empty list when the folder is missing', async () => {
    t = await startApp({ benchmarkLiveDir: join(tempDir(), 'none') })
    const res = await t.app.inject('/api/benchmarks/live')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ runs: [] })
  })
  it('rejects a report without task success on both paths', () => {
    const bad = live('2026-12-22T09:00:00Z')
    delete (bad.results.paths.baseline as Partial<ReturnType<typeof path>>).quality
    expect(summarizeLiveReport('x', bad, false)).toBeNull()
  })
  it('reads every committed live run in the repository', () => {
    const dir = join(REPO_ROOT, 'docs/evidence/bench-live')
    const committed = readdirSync(dir).filter((n) => !n.startsWith('.'))
    const runs = readLiveRuns(dir)
    expect(runs.map((r) => r.name).sort()).toEqual(committed.sort())
    for (const r of runs) {
      expect(r.scenarios).toBe(68)
      for (const p of ['baseline', 'improved'] as const) expect(r.paths[p].taskSuccess.den).toBe(68)
    }
  })
})

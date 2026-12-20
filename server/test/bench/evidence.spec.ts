import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TARGETS_PATH } from '../../src/bench/cli.js'
import { type BenchReport, buildReport, readTraces, renderMarkdown } from '../../src/bench/report.js'
import { loadTargets } from '../../src/bench/targets.js'
import { REPO_ROOT, loadDataset } from '../../src/eval/loader.js'

const dir = join(REPO_ROOT, 'docs/evidence/bench')
const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]))
const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as BenchReport
const ds = loadDataset()

describe('committed mock benchmark evidence', () => {
  it('has one trace per scenario and path, and a label on the report', () => {
    const traces = readTraces(dir)
    for (const p of ['baseline', 'improved']) expect(traces.filter((t) => t.path === p).length).toBe(ds.scenarios.length)
    expect(report.label).toBe('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(report.live).toMatchObject({ status: 'unmeasured' })
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(report.meta).toMatchObject({ datasetVersion: ds.datasetVersion, datasetRevision: ds.revision, model: 'mock' })
  })
  it('is derived from its traces: counts, quality, tokens, spend, targets and failures match a rebuild', () => {
    const targets = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
    const smoke = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/evidence/smoke-actions/report.json'), 'utf8')).totals
    const again = buildReport(readTraces(dir), report.meta, targets, { passed: smoke.passed, total: smoke.expected })
    for (const p of ['baseline', 'improved'] as const) {
      const [a, b] = [report.mock.paths[p], again.mock.paths[p]]
      expect({ c: a.counts, q: a.quality, t: a.tokens, s: a.spend, n: a.scenarios }).toEqual({ c: b.counts, q: b.quality, t: b.tokens, s: b.spend, n: b.scenarios })
    }
    expect(report.mock.failures).toEqual(again.mock.failures)
    expect(report.mock.missedTargets).toEqual(again.mock.missedTargets)
    expect(report.mock.regressions.filter((r) => r.kind !== 'latency')).toEqual(again.mock.regressions.filter((r) => r.kind !== 'latency'))
    expect(report.mock.targets.map((t) => [t.id, t.paths.improved?.verdict]).filter(([id]) => !String(id).includes('p95'))).toEqual(again.mock.targets.map((t) => [t.id, t.paths.improved?.verdict]).filter(([id]) => !String(id).includes('p95')))
    expect(renderMarkdown(again)).toContain('## Live results')
  })
  it('publishes the same report to docs/benchmarks/latest.json', () => {
    expect(JSON.parse(readFileSync(join(REPO_ROOT, 'docs/benchmarks/latest.json'), 'utf8'))).toEqual(report)
  })
  it('lists every failed scenario of the improved path and none of the baseline path when the traces say so', () => {
    const failed = readTraces(dir).filter((t) => t.status !== 'pass')
    for (const t of failed) expect(report.mock.failures).toContainEqual(expect.objectContaining({ path: t.path, id: t.scenarioId }))
  })
  it('holds no unmasked email, phone number, secret, timestamp or absolute path', () => {
    for (const f of [...files(dir), join(REPO_ROOT, 'docs/benchmarks/latest.json')]) {
      const text = readFileSync(f, 'utf8')
      expect(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g)?.filter((e) => !e.includes('***')) ?? [], f).toEqual([])
      expect(text, f).not.toMatch(/\+?1-555-\d{4}/)
      expect(text, f).not.toMatch(/sk-[A-Za-z0-9]{10,}|api[_-]?key|reasoning/i)
      expect(text, f).not.toMatch(/"(startedAt|finishedAt|runId)"/)
      expect(text, f).not.toMatch(/\/home\/|\/Users\/|\/tmp\//)
    }
  })
  it('stays small enough to commit', () => {
    expect(files(dir).reduce((n, f) => n + statSync(f).size, 0)).toBeLessThan(3 * 1024 * 1024)
  })
})

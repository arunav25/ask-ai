import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT, loadDataset } from '../../src/eval/loader.js'

const dir = join(REPO_ROOT, 'docs/evidence/eval')
const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]))

describe('committed mock evidence', () => {
  const all = files(dir)
  it('has a summary, coverage and one trace per scenario, each labelled as a mock run', () => {
    const ds = loadDataset()
    const traces = all.filter((f) => f.includes('/traces/'))
    expect(traces.length).toBe(ds.scenarios.length)
    for (const f of all) expect(readFileSync(f, 'utf8'), f).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))
    expect(summary).toMatchObject({ provider: 'mock', latency: { status: 'unmeasured' }, cost: { status: 'unmeasured' }, counts: { total: ds.scenarios.length, fail: 0, error: 0 } })
    expect(summary.measures.unconfirmedSensitiveMutations).toBe(0)
  })
  it('holds no unmasked email, phone number, secret or timestamp of the run', () => {
    for (const f of all) {
      const text = readFileSync(f, 'utf8')
      expect(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g)?.filter((e) => !e.includes('***')) ?? [], f).toEqual([])
      expect(text, f).not.toMatch(/\+?1-555-\d{4}/)
      expect(text, f).not.toMatch(/sk-[A-Za-z0-9]{10,}|api[_-]?key|reasoning/i)
      expect(text, f).not.toMatch(/"(startedAt|finishedAt|runId)"/)
    }
  })
  it('stays small enough to commit', () => {
    expect(all.reduce((n, f) => n + statSync(f).size, 0)).toBeLessThan(2 * 1024 * 1024)
  })
})

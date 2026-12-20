import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { buildReport, renderMarkdown, writeReport } from './report.js'
import type { CaseResult } from './runCase.js'

const todo = readTodoCatalog()
const row = (id: string, over: Partial<CaseResult> = {}): CaseResult => ({
  id,
  name: `name ${id}`,
  moduleId: id.split('.')[0]!,
  effects: ['read'],
  status: 'pass',
  placeholder: { kind: 'ok' },
  stateDelta: 'none',
  confirmationGate: 'n/a',
  inputDependence: 'distinct_outputs',
  durationMs: Math.random() * 1000,
  ...over,
})

describe('smoke report', () => {
  const rows = [row('M02.A01'), row('M01.A02', { status: 'fail', failedRule: 'no_valid_input:x' }), row('M01.A01')]
  it('is sorted by ID, counts failures and carries no durations', () => {
    const r = buildReport(rows, todo)
    expect(r.results.map((x) => x.id)).toEqual(['M01.A01', 'M01.A02', 'M02.A01'])
    expect(r.totals).toMatchObject({ expected: 500, passed: 2, failed: 1 })
    expect(JSON.stringify(r)).not.toContain('durationMs')
    expect(renderMarkdown(r)).toContain('| M01.A02 | name M01.A02 | read | fail (no_valid_input:x)')
  })
  it('writes byte-identical files whatever the completion order', () => {
    const dirs = [mkdtempSync(join(tmpdir(), 'rep-')), mkdtempSync(join(tmpdir(), 'rep-'))]
    try {
      writeReport(dirs[0]!, buildReport(rows, todo))
      writeReport(dirs[1]!, buildReport([...rows].reverse().map((x) => ({ ...x, durationMs: 1 })), todo))
      for (const f of ['report.json', 'report.md']) expect(readFileSync(join(dirs[0]!, f), 'utf8')).toBe(readFileSync(join(dirs[1]!, f), 'utf8'))
    } finally {
      for (const d of dirs) rmSync(d, { recursive: true, force: true })
    }
  })
})

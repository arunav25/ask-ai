import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadRegistry } from '../../src/registry/index.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { type Template, makeTemplate } from './harness.js'
import { OVERRIDES } from './overrides.js'
import { buildReport, writeDurations, writeReport } from './report.js'
import { type CaseResult, runCase } from './runCase.js'

const only = process.env.ASK_AI_SMOKE_ONLY || undefined
const reportDir = process.env.ASK_AI_SMOKE_REPORT_DIR
const todo = readTodoCatalog()
const results: CaseResult[] = []
let template: Template
let registry: Awaited<ReturnType<typeof loadRegistry>>
const fetchSpy = vi.spyOn(globalThis, 'fetch')

beforeAll(async () => {
  template = makeTemplate()
  registry = await loadRegistry()
})
afterAll(() => {
  template?.dispose()
  const allPassed = results.every((r) => r.status === 'pass')
  if (reportDir && !only && allPassed) {
    writeReport(reportDir, buildReport(results, todo))
    writeDurations(reportDir, results)
  }
})

describe('smoke: every registered handler', () => {
  for (const { id, name } of todo.actions.filter((a) => !only || a.id.startsWith(only))) {
    it(`${id} smoke: ${name}`, async () => {
      const entry = registry.get(id)
      expect(entry, `${id} is not registered`).toBeDefined()
      const r = await runCase(registry, entry!, template, OVERRIDES[id])
      results.push(r)
      // Yield so vitest's worker RPC can flush between CPU-heavy cases.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(r.status === 'pass' ? 'pass' : `${id} failed: ${r.failedRule}`).toBe('pass')
    })
  }
  it('registers exactly the TODO.md catalog and made no network call', () => {
    if (!only) {
      expect(registry.size().actions).toBe(todo.actions.length)
      expect(results).toHaveLength(todo.actions.length)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

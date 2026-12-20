import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client'
import type { BenchReport, LatencyCell } from '../src/benchTypes'

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../src/api/client', async (orig) => ({ ...(await orig<typeof import('../src/api/client')>()), getLatestBenchmark: () => api.get() }))

import App from '../src/App.vue'
import BenchmarksPage from '../src/components/BenchmarksPage.vue'

const cell = (p95: number, over: Partial<LatencyCell> = {}): LatencyCell => ({ n: 135, p50: { status: 'measured', value: 6 }, p95: { status: 'measured', value: p95 }, timeouts: 2, missingFirst: 1, lowN: false, ...over })
const ratio = (num: number, den: number) => ({ num, den, value: num / den })
const path = (taskSuccess = ratio(165, 168)) => ({
  scenarios: 168,
  requests: 185,
  counts: { pass: 165, fail: 3, error: 0, timeout: 0 },
  latency: { direct: { first: cell(12), completion: cell(28) }, complex: { first: cell(9, { lowN: true }), completion: cell(20) } },
  tokens: { calls: 182, retries: 7, input: 234693, cacheRead: 0, cacheWrite: 0, output: 5671 },
  spend: { totalMicros: 789144, perRequestMicros: { status: 'measured' as const, value: 4266 }, perSuccessMicros: { status: 'undefined' as const, reason: 'zero successful tasks' } },
  quality: { selection: ratio(165, 168), parameters: ratio(139, 140), finalState: ratio(167, 168), taskSuccess, unconfirmedSensitive: 0 },
})
const report = (): BenchReport => ({
  label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK',
  meta: { gitSha: 'abc', datasetVersion: '1.0.0', datasetRevision: 1, reps: 1, timeoutMs: 20000, cachePolicy: 'cold', model: 'mock', command: 'npm run bench -- --provider mock', timingNote: 'machine dependent', pricing: { currency: 'USD', source: 'https://example.test/p', asOf: '2026-12-20' } },
  mock: {
    note: 'Mock provider. Not a claim about live performance.',
    paths: { baseline: path(ratio(168, 168)), improved: path() },
    comparison: { inputTokens: { status: 'measured', value: -0.375 }, costReduction: { status: 'measured', value: 0.338 } },
    targets: [
      { id: 'task_success', label: 'End-to-end task success', comparator: '>=', threshold: 0.9, unit: 'ratio', basis: 'mock-derived', paths: { baseline: { value: { status: 'measured', value: 1 }, verdict: 'met' }, improved: { value: { status: 'measured', value: 0.85 }, verdict: 'missed' } } },
      { id: 'smoke_coverage', label: 'Smoke-test coverage', comparator: '>=', threshold: 500, unit: 'count', basis: 'smoke-report', paths: { improved: { value: { status: 'unmeasured' }, verdict: 'unmeasured' } } },
    ],
    missedTargets: ['task_success (improved)'],
    regressions: [{ id: 'E-multi-005', kind: 'task', base: 'pass', now: 'fail' }],
    failures: [{ path: 'improved', id: 'E-multi-005', status: 'fail', reason: 'selection:turn0.actions' }],
  },
  live: { status: 'unmeasured', reason: 'No live budget was authorized.' },
  limitations: ['Timings are mock compute only.'],
})

beforeEach(() => {
  api.get.mockReset()
  location.hash = ''
})

describe('BenchmarksPage', () => {
  it('renders the banner, targets with badges, tables, regressions, failures and limitations', async () => {
    api.get.mockResolvedValue(report())
    const w = mount(BenchmarksPage)
    await flushPromises()
    expect(w.get('[data-testid=bench-banner]').text()).toBe('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    const targets = w.get('[data-testid=bench-targets]')
    expect(targets.text()).toContain('85.0% missed')
    expect(targets.text()).toContain('unmeasured')
    expect(w.get('[data-testid=bench-latency]').text()).toContain('6.0 / 12.0')
    expect(w.get('[data-testid=bench-latency]').text()).toContain('(low n)')
    expect(w.get('[data-testid=bench-spend]').text()).toContain('undefined')
    expect(w.get('[data-testid=bench-quality]').text()).toContain('98.2% (165/168)')
    expect(w.text()).toContain('task_success (improved)')
    expect(w.text()).toContain('E-multi-005 (task): pass to fail')
    expect(w.text()).toContain('improved E-multi-005: fail, selection:turn0.actions')
    expect(w.text()).toContain('Timings are mock compute only.')
  })
  it('shows the live tab as unmeasured and keeps the banner', async () => {
    api.get.mockResolvedValue(report())
    const w = mount(BenchmarksPage)
    await flushPromises()
    await w.findAll('[role=tab]')[1]!.trigger('click')
    expect(w.get('[data-testid=bench-live]').text()).toContain('unmeasured')
    expect(w.find('[data-testid=bench-targets]').exists()).toBe(false)
    expect(w.find('[data-testid=bench-banner]').exists()).toBe(true)
  })
  it('shows the empty state on 404 with the banner visible', async () => {
    api.get.mockRejectedValue(new ApiError('not_found', 'No benchmark report has been generated yet.', 404))
    const w = mount(BenchmarksPage)
    await flushPromises()
    expect(w.get('[data-testid=bench-empty]').text()).toContain('npm run bench')
    expect(w.find('[data-testid=bench-banner]').exists()).toBe(true)
  })
  it('shows an error with a retry on a failed fetch', async () => {
    api.get.mockRejectedValueOnce(new ApiError('network_error', 'Could not reach the server.', 0)).mockResolvedValueOnce(report())
    const w = mount(BenchmarksPage)
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('Could not reach the server.')
    await w.get('[role=alert] button').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid=bench-targets]').exists()).toBe(true)
  })
})

describe('route', () => {
  it('opens the page at #/benchmarks and leaves it again', async () => {
    api.get.mockResolvedValue(report())
    location.hash = '#/benchmarks'
    const w = mount(App)
    await flushPromises()
    expect(w.find('[data-testid=bench-banner]').exists()).toBe(true)
    location.hash = '#/'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flushPromises()
    expect(w.find('[data-testid=bench-banner]').exists()).toBe(false)
    w.unmount()
  })
})

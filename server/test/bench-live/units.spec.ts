import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { UsageError } from '../../src/eval/args.js'
import { loadDataset, readCaseTypes } from '../../src/eval/loader.js'
import { liveGate } from '../../src/bench/gate.js'
import { createBudget } from '../../src/bench/live/budget.js'
import { classifyInfra } from '../../src/bench/live/infra.js'
import { confineLive, parseLiveArgs } from '../../src/bench/live/args.js'
import { createRunGuard, newStats } from '../../src/bench/live/guard.js'
import { SMOKE_IDS, selectSmoke } from '../../src/bench/live/smoke.js'
import { confineBenchOut } from '../../src/bench/cli.js'
import { confineOut } from '../../src/eval/args.js'
import { createRateLimiter } from '../../src/llm/rateLimit.js'
import { classify429 } from '../../src/llm/quota.js'
import { manualScheduler } from '../../src/llm/scheduler.js'
import { LlmError } from '../../src/llm/types.js'
import { perDay429, perMinute429 } from './fakeLive.js'

const dirs: string[] = []
const tmp = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), 'askai-units-'))) - 1]!
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const OK = { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' }

describe('gate', () => {
  it('keeps the three refusals and accepts the real provider names', () => {
    expect(liveGate(['--provider', 'gemini', '--budget-usd', '1'], {})).toMatchObject({ ok: false, exit: 2 })
    expect(liveGate(['--provider', 'gemini'], OK)).toMatchObject({ ok: false, exit: 2 })
    expect(liveGate(['--provider', 'live', '--budget-usd', '1'], OK)).toMatchObject({ ok: false, exit: 2 })
    for (const p of ['gemini', 'openai', 'anthropic']) expect(liveGate(['--provider', p, '--budget-usd', '1'], OK)).toMatchObject({ ok: true, provider: p })
  })
})

describe('live args', () => {
  const base = ['--provider', 'gemini', '--budget-usd', '2']
  it('defaults to concurrency 1 and no rpm cap, and reads the live flags', () => {
    expect(parseLiveArgs(base, 'bench')).toMatchObject({ concurrency: 1, resume: false, split: 'all' })
    expect(parseLiveArgs(base, 'bench').maxRpm).toBeUndefined()
    expect(parseLiveArgs([...base, '--concurrency', '4', '--max-rpm', '10', '--subset', 'smoke', '--label', 'a.b-1'], 'bench')).toMatchObject({ concurrency: 4, maxRpm: 10, subset: 'smoke', label: 'a.b-1' })
    expect(parseLiveArgs([...base, '--resume', 'x1'], 'eval')).toMatchObject({ resume: true, label: 'x1' })
  })
  it.each([['--concurrency', '0'], ['--concurrency', '33'], ['--max-rpm', '0'], ['--subset', 'big'], ['--resume', '../x'], ['--label', 'A'], ['--label', 'a..b'], ['--label', '/abs'], ['--out', 'x'], ['--publish'], ['--cache', 'warm'], ['--bogus']])('rejects %j', (...flags) => {
    expect(() => parseLiveArgs([...base, ...flags], 'bench')).toThrow(UsageError)
  })
  it('rejects a label and a resume that name different folders', () => {
    expect(() => parseLiveArgs([...base, '--label', 'a', '--resume', 'b'], 'bench')).toThrow(UsageError)
  })
})

describe('output confinement', () => {
  it('puts live output under docs/evidence/<kind>-live/<label> only', () => {
    const r = tmp()
    expect(confineLive('bench', 'run-1', r)).toBe(join(r, 'docs/evidence/bench-live/run-1'))
    expect(confineLive('eval', 'run-1', r)).toBe(join(r, 'docs/evidence/eval-live/run-1'))
    for (const bad of ['..', '../x', 'a/b', 'a\\b', '', '/etc', '.hidden/..']) expect(() => confineLive('bench', bad, r)).toThrow(UsageError)
  })
  it('rejects a label folder or a live root that is a link out of the repository', () => {
    const r = tmp()
    const outside = tmp()
    mkdirSync(join(r, 'docs/evidence/bench-live'), { recursive: true })
    symlinkSync(outside, join(r, 'docs/evidence/bench-live/evil'))
    expect(() => confineLive('bench', 'evil', r)).toThrow(UsageError)
    mkdirSync(join(r, 'docs/evidence'), { recursive: true })
    symlinkSync(outside, join(r, 'docs/evidence/eval-live'))
    expect(() => confineLive('eval', 'ok', r)).toThrow(UsageError)
  })
  it('keeps mock and live roots apart', () => {
    const r = tmp()
    expect(() => confineBenchOut('docs/evidence/bench-live/x', r)).toThrow(UsageError)
    expect(() => confineOut('docs/evidence/eval-live/x', r)).toThrow(UsageError)
  })
})

describe('smoke subset', () => {
  it('is 10 existing scenarios that cover all 7 case types', () => {
    const ds = loadDataset()
    expect(SMOKE_IDS).toHaveLength(10)
    expect(new Set(SMOKE_IDS).size).toBe(10)
    const picked = selectSmoke(ds.scenarios)
    expect(picked.map((s) => s.id).sort()).toEqual([...SMOKE_IDS].sort())
    expect(new Set(picked.map((s) => s.caseType))).toEqual(new Set(readCaseTypes()))
    expect(readCaseTypes()).toHaveLength(7)
  })
})

describe('429 classification', () => {
  it('reads a Gemini per-minute 429 and the larger of Retry-After and retryDelay', () => {
    expect(classify429('2', perMinute429('21s'))).toEqual({ kind: 'per_minute', retryDelayMs: 21_000 })
    expect(classify429('40', perMinute429('21s'))).toEqual({ kind: 'per_minute', retryDelayMs: 40_000 })
  })
  it('reads a Gemini per-day QuotaFailure as a daily quota whatever the delay', () => {
    expect(classify429(null, perDay429('30s'))).toEqual({ kind: 'per_day', retryDelayMs: 30_000 })
  })
  it('treats a delay over 5 minutes as daily, and exactly 5 minutes as retryable', () => {
    expect(classify429(null, perMinute429('300s')).kind).toBe('per_minute')
    expect(classify429(null, perMinute429('300.001s')).kind).toBe('per_day')
    expect(classify429('301', undefined).kind).toBe('per_day')
  })
  it('reads Retry-After as seconds or an HTTP date, and survives a malformed or empty body', () => {
    expect(classify429('7', undefined)).toEqual({ kind: 'unknown', retryDelayMs: 7000 })
    expect(classify429(new Date(Date.now() + 9000).toUTCString(), null).retryDelayMs).toBeGreaterThan(7000)
    expect(classify429(null, 'garbage')).toEqual({ kind: 'unknown' })
    expect(classify429(null, { error: { details: 'x' } })).toEqual({ kind: 'unknown' })
  })
  it('reads OpenAI and Anthropic bodies', () => {
    expect(classify429(null, { error: { type: 'insufficient_quota', code: 'insufficient_quota' } }).kind).toBe('per_day')
    expect(classify429('3', { error: { type: 'requests', code: 'rate_limit_exceeded' } })).toEqual({ kind: 'per_minute', retryDelayMs: 3000 })
    expect(classify429('3', { type: 'error', error: { type: 'rate_limit_error' } }).kind).toBe('per_minute')
  })
})

describe('--max-rpm', () => {
  it('never starts more than n requests in a 60 s window across concurrent workers', async () => {
    const sched = manualScheduler()
    const lim = createRateLimiter({ maxRpm: 3, scheduler: sched })
    const starts: number[] = []
    const worker = async () => {
      for (let i = 0; i < 3; i++) {
        await lim.acquire()
        starts.push(sched.now())
      }
    }
    const all = Promise.all([worker(), worker(), worker(), worker()])
    for (let i = 0; i < 4; i++) await sched.advance(60_000)
    await all
    expect(starts).toHaveLength(12)
    for (const s of starts) expect(starts.filter((x) => x >= s && x < s + 60_000).length).toBeLessThanOrEqual(3)
    expect(starts.filter((x) => x === 0)).toHaveLength(3)
    expect(starts.filter((x) => x === 60_000)).toHaveLength(3)
  })
  it('adds no wait when unlimited', async () => {
    const sched = manualScheduler()
    const guard = createRunGuard({ scheduler: sched })
    const stats = newStats()
    const gate = guard.gateFor(stats)
    for (let i = 0; i < 50; i++) await gate()
    expect(stats.waitedMs).toBe(0)
    expect(sched.sleeps).toEqual([])
    expect(guard.attempts()).toBe(50)
  })
  it('counts every attempt, so retries are paced as well, and abortAll frees waiters on a quota stop', async () => {
    const sched = manualScheduler()
    const guard = createRunGuard({ maxRpm: 1, scheduler: sched })
    const gate = guard.gateFor(newStats())
    await gate()
    const second = gate().catch((e: unknown) => e)
    await sched.advance(1000)
    guard.stop('quota')
    expect(await second).toBeInstanceOf(LlmError)
  })
})

describe('budget', () => {
  it('runs the first job, then stops before a job that could exceed the budget', () => {
    const b = createBudget({ budgetMicros: 2500, priorMicros: 0 })
    expect(b.tryReserve()).toBe('ok')
    expect(b.tryReserve()).toBe('wait')
    b.settle(1200)
    expect(b.tryReserve()).toBe('ok')
    b.settle(1200)
    expect(b.tryReserve()).toBe('stop')
    expect(b.overshootMicros).toBe(0)
  })
  it('counts spend carried over from an earlier segment', () => {
    expect(createBudget({ budgetMicros: 2500, priorMicros: 2400, priorLargestMicros: 1200 }).tryReserve()).toBe('stop')
    expect(createBudget({ budgetMicros: 2500, priorMicros: 2500 }).tryReserve()).toBe('stop')
  })
  it('reports an overshoot instead of hiding it', () => {
    const b = createBudget({ budgetMicros: 1000, priorMicros: 0 })
    b.tryReserve()
    b.settle(1500)
    expect(b.overshootMicros).toBe(500)
  })
})

describe('infra classification', () => {
  const x = { status: 'fail' as const, failedCodes: [] as string[], quotaStopped: false, timedOut: false, inFlightAtTimeout: false }
  it('maps provider trouble to infra and wrong answers to task failures', () => {
    expect(classifyInfra({ ...x, status: 'pass', failedCodes: ['provider_error'] })).toBeNull()
    expect(classifyInfra(x)).toBeNull()
    expect(classifyInfra({ ...x, failedCodes: ['invalid_output'] })).toBeNull()
    expect(classifyInfra({ ...x, quotaStopped: true })).toBe('quota')
    expect(classifyInfra({ ...x, failedCodes: ['rate_limited'] })).toBe('rate_limited')
    expect(classifyInfra({ ...x, failedCodes: ['timeout'] })).toBe('timeout')
    expect(classifyInfra({ ...x, failedCodes: ['provider_error'] })).toBe('provider_down')
    expect(classifyInfra({ ...x, timedOut: true, inFlightAtTimeout: true })).toBe('timeout')
    expect(classifyInfra({ ...x, timedOut: true })).toBeNull()
  })
})

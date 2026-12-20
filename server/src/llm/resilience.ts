import { type Pricing, addUsage, computeCostMicros, emptyUsage, microsToUsd } from './cost.js'
import { type Scheduler, realScheduler } from './scheduler.js'
import {
  type AttemptRecord,
  type AttemptSink,
  type CapHit,
  type LlmCallContext,
  type LlmClient,
  LlmError,
  type LlmMessage,
  type LlmOutput,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LlmUsage,
  type LlmValidationIssue,
} from './types.js'
import { callWithTimeout } from './withTimeout.js'

export interface ResilienceConfig {
  maxRetries: number
  backoffBaseMs: number
  backoffCapMs: number
  maxRepairs: number
  totalTimeoutMs: number
  maxRepairIssueChars: number
}

/** Shared by every call of one user request, so agent loops cannot multiply the caps. */
export class RequestBudget {
  private retries: number
  private repairs: number
  private attempts = 0
  private readonly deadline: number
  constructor(
    limits: { maxRetries: number; maxRepairs: number; totalTimeoutMs: number },
    private readonly now: () => number,
  ) {
    this.retries = limits.maxRetries
    this.repairs = limits.maxRepairs
    this.deadline = now() + limits.totalTimeoutMs
  }
  retriesLeft = () => this.retries
  repairsLeft = () => this.repairs
  remainingMs = () => this.deadline - this.now()
  consumeRetry(): void {
    this.retries = Math.max(0, this.retries - 1)
  }
  consumeRepair(): void {
    this.repairs = Math.max(0, this.repairs - 1)
  }
  nextAttempt(): number {
    return ++this.attempts
  }
}

function toLlmError(e: unknown): LlmError {
  if (e instanceof LlmError) return e
  return new LlmError('provider_error', 'provider call failed', false)
}

function describeOutput(o: LlmOutput, max: number): string {
  const s = o.kind === 'text' ? o.text : o.kind === 'json' ? JSON.stringify(o.value) : JSON.stringify({ tool: o.name, input: o.input })
  return (s ?? '').slice(0, max)
}

function repairMessages(req: LlmRequest, out: LlmOutput, issues: LlmValidationIssue[], max: number): LlmMessage[] {
  const list = issues.map((i) => (i.path ? `${i.code} at ${i.path}` : i.code)).join(', ')
  return [
    ...req.messages,
    { role: 'assistant', content: describeOutput(out, max) || '(empty)' },
    { role: 'user', content: `Previous answer failed validation: ${list}. Return corrected output.` },
  ]
}

export function createLlmClient(deps: {
  provider: LlmProvider
  cfg: ResilienceConfig
  pricing: Pricing
  scheduler?: Scheduler
  sink?: AttemptSink
  /** Awaited before every provider attempt, outside the attempt timeout. Rate limiting lives here. */
  beforeAttempt?: (signal?: AbortSignal) => Promise<void>
}): LlmClient {
  const { provider, cfg, pricing } = deps
  const sched = deps.scheduler ?? realScheduler
  return {
    providerName: provider.name,
    model: provider.model,
    pricing,
    async complete(req: LlmRequest, ctx: LlmCallContext = {}): Promise<LlmResponse> {
      const budget = ctx.budget ?? new RequestBudget(cfg, () => sched.now())
      const sink = ctx.sink ?? deps.sink
      const requestId = req.requestId ?? 'unassigned'
      const start = sched.now()
      let usage: LlmUsage = emptyUsage
      let calls = 0
      let costMicros = 0
      let kind: AttemptRecord['kind'] = 'first'
      let messages = req.messages
      let system = req.system
      let backoffStep = 0
      let timeoutRetries = 0

      const fail = (e: LlmError, capHit?: CapHit): never => {
        e.info = { ...e.info, capHit: capHit ?? e.info.capHit, usage, calls, costUsd: microsToUsd(costMicros) }
        throw e
      }
      const record = (r: Omit<AttemptRecord, 'requestId' | 'attempt' | 'provider' | 'pricing' | 'purpose'>) => {
        costMicros += r.costMicros
        try {
          sink?.onAttempt({
            ...r,
            requestId,
            attempt: budget.nextAttempt(),
            provider: provider.name,
            purpose: req.purpose,
            pricing,
          })
        } catch {
          // A broken sink must never fail the model call.
        }
      }

      for (;;) {
        const remaining = budget.remainingMs()
        if (remaining <= 0) fail(new LlmError('timeout', 'request time budget used up', false), 'total_time')
        if (deps.beforeAttempt) {
          try {
            await deps.beforeAttempt(req.signal)
          } catch (raw) {
            fail(toLlmError(raw))
          }
        }
        const t0 = sched.now()
        let res
        try {
          res = await callWithTimeout(
            Math.min(req.timeoutMs, remaining),
            req.signal,
            (s) => provider.attempt({ ...req, system, messages }, s),
            sched,
          )
        } catch (raw) {
          const err = toLlmError(raw)
          calls++
          const u = err.info.usage ?? emptyUsage
          usage = addUsage(usage, u)
          record({
            kind,
            model: provider.model,
            usage: u,
            costMicros: computeCostMicros(u, pricing),
            latencyMs: Math.round(sched.now() - t0),
            outcome: 'error',
            errorCode: err.code,
            httpStatus: err.info.status,
          })
          const retryable =
            err.transient && err.code !== 'aborted' && !req.signal?.aborted && (err.code !== 'timeout' || timeoutRetries < 1)
          if (!retryable) fail(err)
          if (budget.retriesLeft() <= 0) fail(err, 'max_retries')
          const delay = Math.max(
            Math.floor(sched.random() * Math.min(cfg.backoffCapMs, cfg.backoffBaseMs * 2 ** backoffStep)),
            err.info.retryAfterMs ?? 0,
          )
          if (budget.remainingMs() - delay <= 100) fail(err, 'total_time')
          budget.consumeRetry()
          backoffStep++
          if (err.code === 'timeout') timeoutRetries++
          try {
            await sched.sleep(delay, req.signal)
          } catch {
            fail(new LlmError('aborted', 'model call aborted by caller', false))
          }
          kind = 'retry'
          continue
        }
        calls++
        usage = addUsage(usage, res.usage)
        record({
          kind,
          model: res.model,
          usage: res.usage,
          costMicros: computeCostMicros(res.usage, pricing),
          latencyMs: Math.round(sched.now() - t0),
          outcome: 'ok',
        })
        const issues = req.validate?.(res.output) ?? null
        if (!issues || issues.length === 0) {
          return {
            output: res.output,
            usage,
            calls,
            latencyMs: Math.round(sched.now() - start),
            model: res.model,
            costUsd: microsToUsd(costMicros),
          }
        }
        if (budget.repairsLeft() <= 0) {
          fail(new LlmError('invalid_output', `model output stayed invalid after ${calls} call(s)`, false, { attempts: calls, issues }), 'max_repairs')
        }
        budget.consumeRepair()
        messages = repairMessages(req, res.output, issues, cfg.maxRepairIssueChars)
        system = req.onRepair?.(issues) ?? system
        kind = 'repair'
      }
    },
  }
}

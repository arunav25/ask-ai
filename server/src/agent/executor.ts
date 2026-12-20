import { performance } from 'node:perf_hooks'
import type { ScopeStep } from '../domain/policy.js'
import type { DispatchFailure, DispatchResult, Dispatcher } from '../registry/dispatcher.js'
import type { Workspace } from '../registry/types.js'
import { DEFAULT_ACTOR, DEFAULT_WORKSPACE, createExecutionContext } from '../registry/context.js'
import { isMutating } from '../registry/ids.js'
import type { Registry } from '../registry/registry.js'
import type { Actor, VerifyHint } from '../registry/types.js'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { canonicalJson } from '../storage/stateHash.js'
import type { ConfirmationGrant } from './confirmGrant.js'
import { weekBounds } from '../domain/policy.js'
import type { SkipRules } from '../domain/reminders.js'
import { FAN_OUT_ID, FAN_OUT_NAME, type FanOutRecord, expandFanOut } from './derived.js'
import { REMINDERS_ID, REMINDERS_NAME, type RemindersRecord, customersOf, expandReminders, factsFrom, readReminderInputs, readSteps } from './derivedReminders.js'
import { type OperationRepo, confirmedKey, operationKey } from './operations.js'
import { isReversal } from './planFrame.js'
import { effectAllowed, isRef, parseRef, readRef } from './planValidator.js'
import { toStepView } from './reporter.js'
import { scopeStepOf } from './scope.js'
import type { ReadCache } from './improved/dataCache.js'
import { type ImprovedFlags, MAX_READ_CONCURRENCY } from './improved/flags.js'
import { type PoolStats, type Wave, planWaves, runPool } from './improved/waves.js'
import { type FailureClass, classifyFailure, retryableByUser } from './recovery/classify.js'
import { type RetryLimits, type Sleep, runWithPolicy } from './recovery/policy.js'
import { maskPii } from './trace.js'
import type { ConversationContext, ExecEvent, Outcome, Plan, PlanStep, StepRecord } from './types.js'

export interface ExecInput {
  plan: Plan
  conversationId: string
  requestId: string
  ctx: ConversationContext
  actor?: Actor
  /** The workspace every handler call and cache key is scoped to. Defaults to the default workspace. */
  workspace?: Workspace
  /** `turn` holds confirm-required steps. `confirmed` runs the held plan of an approved confirmation. */
  mode?: 'turn' | 'confirmed'
  confirmation?: {
    id: string
    grant: ConfirmationGrant
    revision: number
    /** Only these records may change. Records added after the preview are not in it. */
    allowedTargets: ReadonlySet<string>
    /** Records that no longer match, with the reason. */
    skipped: ReadonlyMap<string, string>
  }
  /** Turn mode: decides once, at the first mutating step, whether the mutating steps run or are held. */
  decide?: (scope: ScopeStep[]) => 'run' | 'hold'
  /** Checked on resolved args before each write. A reason skips the step. */
  guard?: (actionId: string, args: Record<string, unknown>) => string | undefined
  /** Turn mode: lead ids the user excluded. The fan-out leaves them out. */
  exclusions?: ReadonlySet<string>
  /** Turn mode: what an earlier reminders run of this conversation left. Its skip rules stay on, and only its drafts may be withdrawn. */
  reminders?: { skip: SkipRules; draftIds: readonly string[] }
  /** Improved path switches. Missing means baseline: strictly serial, no read cache. */
  flags?: ImprovedFlags
  /** Most read steps in flight at once. Only used with `flags.concurrentReads`. */
  readConcurrency?: number
  signal?: AbortSignal
  /** Bounded retry and timeout for handler calls. Absent means one attempt and no timeout. */
  limits?: RetryLimits
  /** Wait between attempts. Tests pass a fake. */
  sleep?: Sleep
  /** Steps that must not run again, such as failures a retry may not touch. Their record is copied as it was. */
  carry?: ReadonlyMap<string, StepRecord>
  /** Called synchronously around each step, in order. A throwing hook never breaks the run. */
  onEvent?: (e: ExecEvent) => void
}
export interface ExecStats {
  waves: number
  maxParallel: number
  readLimit: number
  cache?: { hits: number; misses: number }
}
export interface ExecResult {
  steps: StepRecord[]
  ctx: ConversationContext
  /** Steps that wait for approval, with resolved args, and their scope. */
  held?: { plan: Plan; scope: ScopeStep[] }
  stats?: ExecStats
}
export interface Executor {
  run(input: ExecInput): Promise<ExecResult>
}

export const SKIP_REASON = 'A step it depends on did not finish.'
const MAX_IDS = 25

/** The reason shown to the user. Built from the class and the field issues, plus the handler text that is already safe. */
function failureText(e: DispatchFailure, cls: FailureClass, attempts: number): string {
  if (cls === 'conflict') return 'This record was changed by someone else after it was read. Nothing was overwritten.'
  const fields = e.issues?.map((i) => i.path).filter(Boolean).join(', ')
  const base = fields ? `${e.message} Check: ${fields}.` : e.message
  return attempts > 1 ? `${base} Stopped after ${attempts} attempts.` : base
}

/**
 * Orders steps so each runs after its dependencies. Among ready steps, reads that feed another step go first, then
 * steps that depend on others, then independent steps in plan order. A lookup that finds two records is then known before any write runs.
 */
function order(steps: readonly PlanStep[], isRead: (s: PlanStep) => boolean): PlanStep[] {
  const done = new Set<string>()
  const out: PlanStep[] = []
  const rest = [...steps]
  const feeds = new Set(steps.flatMap((s) => s.dependsOn))
  while (rest.length) {
    const ready = (s: PlanStep) => s.dependsOn.every((d) => done.has(d))
    let i = rest.findIndex((s) => ready(s) && isRead(s) && feeds.has(s.id))
    // Then steps that depend on others (a lookup that finds two records surfaces here), then independent steps.
    if (i < 0) i = rest.findIndex((s) => ready(s) && s.dependsOn.length > 0)
    if (i < 0) i = rest.findIndex(ready)
    const [s] = rest.splice(i < 0 ? 0 : i, 1) as [PlanStep]
    done.add(s.id)
    out.push(s)
  }
  return out
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Ids found in a handler output: `id` and `*Id` strings, and ids of list items. */
export function collectIds(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length >= MAX_IDS) return out
  if (Array.isArray(v)) v.forEach((x) => collectIds(x, out, depth + 1))
  else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && /^(id|.*Id)$/.test(k) && out.length < MAX_IDS) out.push(x)
      else if (typeof x === 'object') collectIds(x, out, depth + 1)
    }
  }
  return out
}

function summarize(output: unknown): StepRecord['summary'] {
  if (!isObj(output)) return undefined
  const s: NonNullable<StepRecord['summary']> = {}
  if (typeof output.id === 'string') s.id = output.id
  const name = typeof output.name === 'string' ? output.name : [output.firstName, output.lastName].filter((x) => typeof x === 'string').join(' ')
  if (name) s.name = name
  if (typeof output.email === 'string') s.email = maskPii(output.email) as string
  if ('ownerId' in output) s.ownerId = (output.ownerId as string | null) ?? null
  if (typeof output.active === 'boolean') s.active = output.active
  if (typeof output.total === 'number') s.total = output.total
  return Object.keys(s).length ? s : undefined
}

export function createExecutor(deps: { registry: Registry; dispatcher: Dispatcher; ops: OperationRepo; db: Db; clock: Clock; readCache?: ReadCache }): Executor {
  const { registry, dispatcher, ops, db, clock, readCache } = deps

  return {
    async run(input) {
      const { plan, conversationId, requestId, ctx, actor, mode = 'turn', confirmation, decide, guard, onEvent } = input
      const steps = order(plan.steps ?? [], (st) => {
        const e = registry.get(st.actionId)
        return !!e && !isMutating(e.summary.effects)
      })
      const { signal, limits, carry } = input
      const sleep = input.sleep
      const records = new Map<string, StepRecord>()
      let pending: ConversationContext['pending']
      /** Fan-out child step id -> the fan-out step that made it. */
      const parentOf = new Map<string, string>()
      // A stored confirmation carries its children after the fan-out marker.
      const marker = mode === 'confirmed' ? steps.find((s) => s.actionId === FAN_OUT_ID || s.actionId === REMINDERS_ID) : undefined
      if (marker) for (const s of steps) if (s.group !== undefined) parentOf.set(s.id, marker.id)
      let sub = 0
      const exec = (suffix: string) =>
        createExecutionContext({ storage: db, clock, requestId: `${requestId}:${suffix}:${++sub}`, actor, workspace: input.workspace, confirmation: confirmation?.grant })
      const supportsKey = (actionId: string): boolean => 'idempotencyKey' in ((registry.get(actionId)?.description?.inputSchema.properties as Record<string, unknown> | undefined) ?? {})

      const readBack = async (hint: VerifyHint, writeOutput: unknown, stepId: string) => {
        const r = await dispatcher.dispatch(hint.readActionId, hint.readInput(writeOutput), exec(`${stepId}v`))
        return r.ok ? r.output : undefined
      }
      const matches = (hint: VerifyHint, a: unknown, b: unknown): boolean =>
        isObj(a) && isObj(b) && hint.compare.every((f) => canonicalJson(a[f]) === canonicalJson(b[f]))

      /** A found record is "the same" only if every compared field the request set is equal (text ignores case). */
      const agreesWithArgs = (hint: VerifyHint, found: unknown, args: Record<string, unknown>): boolean =>
        !isObj(found) ||
        hint.compare.every((f) => {
          const want = args[f]
          if (want === undefined || want === null) return true
          const have = found[f]
          return typeof want === 'string' && typeof have === 'string' ? want.toLowerCase() === have.toLowerCase() : canonicalJson(want) === canonicalJson(have)
        })

      /** Finds the record this write would have created. Used for duplicates and uncertain writes. */
      const findExisting = async (hint: VerifyHint, args: unknown, stepId: string): Promise<unknown | undefined> => {
        const f = hint.findExisting
        if (!f) return undefined
        const input = f.readInput(args)
        if (input === undefined) return undefined
        const found = await dispatcher.dispatch(f.readActionId, input, exec(`${stepId}f`))
        if (!found.ok) return undefined
        const id = f.pick(found.output, args)
        return id ? readBack(hint, { id }, stepId) : undefined
      }

      const noLimits: RetryLimits = { maxAttempts: 1, timeoutMs: 0, backoffMs: 0, backoffCapMs: 0, runBudget: { left: 0 } }
      /** One handler call with the retry policy. Without limits it is a single plain dispatch. */
      const attempt = (step: PlanStep, mutating: boolean, call: () => Promise<DispatchResult>, reconcile?: () => Promise<'done' | 'absent' | 'unknown'>) =>
        runWithPolicy(call, {
          limits: limits ?? noLimits,
          mutating,
          signal,
          sleep,
          reconcile,
          timeoutResult: (): DispatchResult => ({
            ok: false,
            error: { code: 'handler_timeout', message: 'The action took too long and was stopped waiting.', actionId: step.actionId, ...(mutating ? { mayHaveCommitted: true } : {}) },
            meta: { actionId: step.actionId, requestId: '', effects: [], startedAt: '', durationMs: limits?.timeoutMs ?? 0 },
          }),
        })

      /** The record this write produced, if it is already there: found by lookup, or an update whose target already holds the wanted values. */
      const alreadyApplied = async (hint: VerifyHint, args: Record<string, unknown>, stepId: string): Promise<unknown | undefined> => {
        const found = await findExisting(hint, args, stepId)
        if (found || hint.findExisting || typeof args.id !== 'string') return found
        const now = await readBack(hint, { id: args.id }, stepId)
        const wanted = hint.compare.some((f) => args[f] !== undefined && args[f] !== null)
        return wanted && now !== undefined && agreesWithArgs(hint, now, args) ? now : undefined
      }

      async function runWrite(step: PlanStep, hint: VerifyHint | undefined, args: Record<string, unknown>, rec: StepRecord): Promise<void> {
        const key = confirmation
          ? confirmedKey({ conversationId, confirmationId: confirmation.id, stepId: step.id, actionId: step.actionId, target: (rec.targets ?? []).join(','), args })
          : operationKey(conversationId, step.actionId, args)
        const meta = confirmation
          ? { planRevision: confirmation.revision, confirmationId: confirmation.id, targetId: (rec.targets ?? []).join(',') || undefined, stepId: step.id }
          : undefined
        // Storage enforces the key a second time where the action takes one.
        const sendArgs = confirmation && args.idempotencyKey === undefined && supportsKey(step.actionId) ? { ...args, idempotencyKey: key.slice(0, 32) } : args
        const succeed = (output: unknown, outcome: Outcome, verified: StepRecord['verified']) => {
          Object.assign(rec, { status: 'succeeded', outcome, verified, output, summary: summarize(output) })
        }
        let state = ops.reserve(conversationId, key, step.actionId, meta)
        if (state.state === 'done' && hint) {
          const rb = await readBack(hint, state.result, step.id)
          if (rb !== undefined && matches(hint, state.result, rb)) return succeed(rb, 'replayed', 'yes')
          // The record changed since. Run the write again.
          ops.release(conversationId, key)
          state = ops.reserve(conversationId, key, step.actionId, meta)
        } else if (state.state === 'done') {
          return succeed(state.result, 'replayed', 'not_available')
        }
        if (state.state === 'started' && hint) {
          const existing = await findExisting(hint, args, step.id)
          if (existing) {
            ops.complete(conversationId, key, existing)
            return succeed(existing, 'already_existed', 'yes')
          }
        }
        // Reconcile before a repeat: a write that may have committed is looked up, never sent twice.
        let reconciled: unknown
        const pr = await attempt(
          step,
          true,
          () => dispatcher.dispatch(step.actionId, sendArgs, exec(step.id)),
          hint
            ? async () => {
                reconciled = await alreadyApplied(hint, args, step.id)
                return reconciled ? 'done' : 'absent'
              }
            : undefined,
        )
        const r = pr.result
        if (pr.attempts.length > 1) rec.attempts = pr.attempts.length
        if (reconciled) {
          ops.complete(conversationId, key, reconciled)
          return succeed(reconciled, 'written', 'yes')
        }
        if (r.ok) {
          ops.complete(conversationId, key, r.output)
          if (!hint) return succeed(r.output, 'written', 'not_available')
          const rb = await readBack(hint, r.output, step.id)
          if (rb !== undefined && matches(hint, r.output, rb)) return succeed(rb, 'written', 'yes')
          Object.assign(rec, { status: 'failed', verified: 'no', reason: 'The change could not be confirmed by a separate read.', output: r.output })
          return
        }
        const e = r.error
        const cls = classifyFailure(e, true)
        const definite = cls === 'definite' || cls === 'conflict'
        if (e.reason === 'duplicate' && hint) {
          const existing = await findExisting(hint, args, step.id)
          if (existing && !agreesWithArgs(hint, existing, args)) {
            Object.assign(rec, {
              status: 'failed',
              verified: 'no',
              errorCode: e.code,
              reason: 'A record with the same unique value already exists with different details. Nothing was changed.',
            })
            ops.release(conversationId, key)
            return
          }
          if (existing) {
            ops.complete(conversationId, key, existing)
            return succeed(existing, 'already_existed', 'yes')
          }
        } else if (!definite && hint) {
          const existing = await alreadyApplied(hint, args, step.id)
          if (existing) {
            ops.complete(conversationId, key, existing)
            return succeed(existing, 'written', 'yes')
          }
        }
        if (definite) ops.release(conversationId, key)
        else ops.markUncertain(conversationId, key, cls, pr.attempts.length)
        Object.assign(rec, {
          status: 'failed',
          errorCode: e.code,
          reason: failureText(e, cls, pr.attempts.length),
          mayHaveCommitted: e.mayHaveCommitted ?? false,
          errorClass: cls,
          retryable: retryableByUser(cls),
          // A write that may have committed and cannot be looked up stays unconfirmed. It is not retried blindly.
          ...(cls === 'uncertain' && !hint ? { unconfirmed: true, retryable: false } : {}),
        })
      }

      const workspaceId = (input.workspace ?? DEFAULT_WORKSPACE).id
      const cacheStats = { hits: 0, misses: 0 }
      /** A read. With the data cache on, a hit skips the handler. A failed read is never stored. */
      const runRead = async (step: PlanStep, args: Record<string, unknown>, rec: StepRecord): Promise<void> => {
        const useCache = !!readCache && !!input.flags?.dataCache && readCache.eligible(step.actionId)
        const who = actor ?? DEFAULT_ACTOR
        const look = useCache ? readCache.lookup({ workspaceId, actorId: who.id, actorRole: who.role, actionId: step.actionId, args }) : undefined
        if (look?.hit) {
          cacheStats.hits++
          Object.assign(rec, { status: 'succeeded', outcome: 'found', output: look.output, summary: summarize(look.output) })
          return
        }
        if (look) cacheStats.misses++
        const pr = await attempt(step, false, () => dispatcher.dispatch(step.actionId, args, exec(step.id)))
        const r = pr.result
        if (pr.attempts.length > 1) rec.attempts = pr.attempts.length
        if (r.ok) {
          if (look?.token) readCache?.populate(look.token, r.output)
          Object.assign(rec, { status: 'succeeded', outcome: 'found', output: r.output, summary: summarize(r.output) })
        } else {
          const cls = classifyFailure(r.error, false)
          Object.assign(rec, { status: 'failed', errorCode: r.error.code, reason: failureText(r.error, cls, pr.attempts.length), errorClass: cls, retryable: retryableByUser(cls) })
        }
      }

      /** Resolves references that are already known. Unknown ones stay as references. No side effects. */
      const peek = (v: unknown): unknown => {
        if (isRef(v)) {
          const p = parseRef(v.$ref)
          const producer = p && records.get(p.stepId)
          if (!p || !producer || producer.status !== 'succeeded') return v
          const r = readRef(producer.output, p.segments)
          return r.found ? r.value : v
        }
        if (Array.isArray(v)) return v.map(peek)
        if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, peek(x)]))
        return v
      }
      const emit = (e: ExecEvent): void => {
        try {
          onEvent?.(e)
        } catch {
          // A subscriber error must never break a turn.
        }
      }
      let previous: StepRecord | undefined
      const settle = (): void => {
        if (previous) emit({ type: 'step_finished', step: toStepView(previous) })
        previous = undefined
      }
      const held: PlanStep[] = []
      const heldScope: ScopeStep[] = []
      let decided: 'run' | 'hold' | undefined
      /** Set once a lookup finds several records. No later write runs until the user chooses. */
      let waiting = false

      /** Checks, holds and resolves references for one step in plan order. Returns the read to run later, or runs a write now. */
      const prepare = async (step: PlanStep, i: number): Promise<(() => Promise<void>) | undefined> => {
        const entry = registry.get(step.actionId)
        const t0 = performance.now()
        const rec: StepRecord = { id: step.id, actionId: step.actionId, name: entry?.summary.name ?? step.actionId, status: 'failed', verified: 'not_available', ...(parentOf.has(step.id) ? { parent: parentOf.get(step.id) } : {}) }
        records.set(step.id, rec)
        settle()
        emit({ type: 'step_started', step: { id: rec.id, actionId: rec.actionId, name: rec.name } })
        previous = rec
        const finish = () => {
          rec.durationMs = Math.round(performance.now() - t0)
        }
        if (!entry) {
          rec.reason = 'Unknown action.'
          finish()
          return undefined
        }
        const carried = carry?.get(step.id)
        if (carried) {
          Object.assign(rec, { ...carried, id: step.id, actionId: step.actionId, name: rec.name })
          finish()
          return undefined
        }
        if (signal?.aborted) {
          Object.assign(rec, { status: 'cancelled', reason: 'The run was stopped before this step.', retryable: Boolean(confirmation) })
          finish()
          return undefined
        }
        const holdStep = () => {
          const args = peek(step.args) as Record<string, unknown>
          const sc = scopeStepOf(entry, step, args)
          Object.assign(rec, { status: 'awaiting_confirmation', args, targets: sc.targets })
          held.push({ ...step, args, dependsOn: step.dependsOn.filter((d) => records.get(d)?.status === 'awaiting_confirmation') })
          if (isMutating(entry.summary.effects)) heldScope.push(sc)
          finish()
        }
        if (step.dependsOn.some((d) => records.get(d)?.status === 'awaiting_confirmation') && step.dependsOn.every((d) => ['succeeded', 'awaiting_confirmation'].includes(records.get(d)?.status ?? ''))) {
          holdStep()
          return undefined
        }
        if (step.dependsOn.some((d) => records.get(d)?.status !== 'succeeded')) {
          Object.assign(rec, { status: 'skipped', reason: SKIP_REASON })
          finish()
          return undefined
        }
        if (waiting && isMutating(entry.summary.effects)) {
          Object.assign(rec, { status: 'blocked', reason: 'Not run: waiting for your choice. Nothing was changed.' })
          finish()
          return undefined
        }
        if (mode === 'turn' && isMutating(entry.summary.effects)) {
          if (decided === undefined) {
            const remaining: ScopeStep[] = []
            for (const s of steps.slice(i)) {
              const e = registry.get(s.actionId)
              if (e && isMutating(e.summary.effects)) remaining.push(scopeStepOf(e, s, peek(s.args) as Record<string, unknown>))
            }
            decided = decide ? decide(remaining) : 'run'
          }
          if (decided === 'hold') {
            holdStep()
            return undefined
          }
          if (!effectAllowed(entry.summary.effects)) {
            Object.assign(rec, { status: 'blocked', reason: 'This action needs confirmation. Nothing was changed.' })
            finish()
            return undefined
          }
        }

        // Resolve references from verified outputs.
        let blocked = false
        const resolve = (v: unknown): unknown => {
          if (blocked) return v
          if (isRef(v)) {
            const p = parseRef(v.$ref)
            const producer = p && records.get(p.stepId)
            if (!p || !producer || producer.status !== 'succeeded') {
              blocked = true
              Object.assign(rec, { status: 'failed', reason: 'A value from an earlier step is not available.' })
              return v
            }
            const r = readRef(producer.output, p.segments)
            if (r.found) return r.value
            blocked = true
            const oneAt = p.segments.findIndex((s) => s.one)
            if (r.count > 1 && oneAt >= 0) {
              const list = readRef(producer.output, p.segments.slice(0, oneAt + 1).map((s, i) => (i === oneAt ? { ...s, one: false } : s)))
              const items = list.found && Array.isArray(list.value) ? list.value.filter(isObj) : []
              const options = items.slice(0, 10).map((x) => ({ id: String(x.id), label: String(x.name ?? x.id) }))
              Object.assign(rec, { status: 'needs_input', reason: `${r.count} matches. Which one do you mean?`, options })
              waiting = true
              pending = {
                question: `${entry.summary.name}: ${r.count} matches. Which one do you mean?`,
                candidateActionIds: [...new Set((plan.steps ?? []).map((s) => s.actionId))],
                options,
              }
            } else {
              Object.assign(rec, { status: 'failed', reason: 'The earlier step found no match to use here.' })
            }
            return v
          }
          if (Array.isArray(v)) return v.map(resolve)
          if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]))
          return v
        }
        const args = resolve(step.args) as Record<string, unknown>
        if (blocked) {
          finish()
          return undefined
        }
        rec.args = args

        // A value that came from a reference can turn a write into a reversal (a null owner). It asks first.
        if (mode === 'turn' && isMutating(entry.summary.effects) && isReversal({ actionId: step.actionId, args })) {
          holdStep()
          return undefined
        }

        if (isMutating(entry.summary.effects)) {
          const barred = guard?.(step.actionId, args)
          if (barred) {
            Object.assign(rec, { status: 'skipped', reason: barred })
            finish()
            return undefined
          }
          if (confirmation) {
            const { targets } = scopeStepOf(entry, step, args)
            rec.targets = targets
            const gone = targets.filter((t) => !confirmation.allowedTargets.has(t) || confirmation.skipped.has(t))
            if (targets.length > 0 && gone.length === targets.length) {
              const why = gone.map((t) => confirmation.skipped.get(t)).find(Boolean)
              Object.assign(rec, { status: 'skipped', reason: why ?? 'This record was not part of the approved list.' })
              finish()
              return undefined
            }
          }
          // Reads that started before this write must not store their result. The workspace is cleared after it, even on failure.
          readCache?.beginWrite(workspaceId)
          try {
            await runWrite(step, entry.action.verify, args, rec)
          } finally {
            readCache?.endWrite(workspaceId)
          }
        } else {
          return async () => {
            try {
              await runRead(step, args, rec)
            } catch {
              Object.assign(rec, { status: 'failed', errorCode: 'handler_error', reason: 'The read could not be completed.' })
            }
            finish()
          }
        }
        finish()
        return undefined
      }

      const flags = input.flags
      const readLimit = Math.max(1, Math.min(MAX_READ_CONCURRENCY, input.readConcurrency ?? 1))
      const waves: Wave[] = flags?.concurrentReads ? planWaves(steps, registry) : steps.map((step) => ({ kind: 'single' as const, step }))
      const pool: PoolStats = { maxInFlight: 0 }
      const indexOf = new Map<string, number>()
      const reindex = () => {
        indexOf.clear()
        steps.forEach((s, i) => indexOf.set(s.id, i))
      }
      reindex()

      /**
       * The derived fan-out step. Turn mode: code reads the audience and reps and builds one assignment and one task per lead,
       * spliced in after this step so the confirmation gate sees the real list. Confirmed mode: the stored list is replayed, never rebuilt.
       */
      const fanOut = async (step: PlanStep): Promise<void> => {
        const t0 = performance.now()
        const rec: StepRecord = { id: step.id, actionId: FAN_OUT_ID, name: FAN_OUT_NAME, status: 'failed', verified: 'not_available' }
        records.set(step.id, rec)
        settle()
        emit({ type: 'step_started', step: { id: rec.id, actionId: rec.actionId, name: rec.name } })
        previous = rec
        const finish = (): void => {
          rec.durationMs = Math.round(performance.now() - t0)
        }
        const found = (r: FanOutRecord): void => {
          Object.assign(rec, { status: 'succeeded', outcome: 'found', output: r, summary: { assigned: r.assignments.length, unassigned: r.unassigned.length } })
        }
        if (mode === 'confirmed') {
          // Only a stored confirmation carries `expanded`. A planner cannot reach this branch in turn mode.
          const stored = isObj(step.args.expanded) ? (step.args.expanded as unknown as FanOutRecord) : undefined
          if (stored) found(stored)
          else rec.reason = 'The approved list is missing. Nothing was changed.'
          return finish()
        }
        if (step.dependsOn.some((d) => records.get(d)?.status !== 'succeeded')) {
          Object.assign(rec, { status: 'skipped', reason: SKIP_REASON })
          return finish()
        }
        const res = expandFanOut({ step, args: peek(step.args), exclusions: input.exclusions ?? new Set(), conversationId })
        if (!res.ok) {
          rec.reason = res.reason
          return finish()
        }
        found(res.record)
        finish()
        steps.splice((indexOf.get(step.id) as number) + 1, 0, ...res.children)
        reindex()
        for (const c of res.children) parentOf.set(c.id, step.id)
        for (const c of res.children) {
          const run = await prepare(c, indexOf.get(c.id) as number)
          if (run) await run()
        }
        if (res.children.some((c) => records.get(c.id)?.status === 'awaiting_confirmation')) {
          held.unshift({ id: step.id, actionId: FAN_OUT_ID, args: { expanded: res.record }, dependsOn: [] })
        }
      }

      /**
       * The derived reminders step (J6). Turn mode: code reads each customer's history, open drafts and tickets, decides, and adds
       * a render and a draft per invoice and a withdrawal per draft of this run that must go. Confirmed mode replays the stored record.
       */
      const reminders = async (step: PlanStep): Promise<void> => {
        const t0 = performance.now()
        const rec: StepRecord = { id: step.id, actionId: REMINDERS_ID, name: REMINDERS_NAME, status: 'failed', verified: 'not_available' }
        records.set(step.id, rec)
        settle()
        emit({ type: 'step_started', step: { id: rec.id, actionId: rec.actionId, name: rec.name } })
        previous = rec
        const finish = (): void => {
          rec.durationMs = Math.round(performance.now() - t0)
        }
        const found = (r: RemindersRecord): void => {
          Object.assign(rec, { status: 'succeeded', outcome: 'found', output: r, summary: { drafted: r.drafts.length, existing: r.existing.length, skipped: r.skipped.length, withdrawn: r.withdraw.length } })
        }
        if (mode === 'confirmed') {
          const stored = isObj(step.args.expanded) ? (step.args.expanded as unknown as RemindersRecord) : undefined
          if (stored) found(stored)
          else rec.reason = 'The approved list is missing. Nothing was changed.'
          return finish()
        }
        if (step.dependsOn.some((d) => records.get(d)?.status !== 'succeeded')) {
          Object.assign(rec, { status: 'skipped', reason: SKIP_REASON })
          return finish()
        }
        const inputs = readReminderInputs(peek(step.args), input.reminders?.skip)
        if (!inputs) {
          rec.reason = 'The overdue invoices or the template could not be read in the expected form. Nothing was changed.'
          return finish()
        }
        const customers = customersOf(inputs.invoices)
        const ws = input.workspace ?? DEFAULT_WORKSPACE
        const week = weekBounds(clock.now(), db.get<{ timezone: string }>('SELECT timezone FROM workspace_settings WHERE id = ?', ws.id)?.timezone ?? ws.timezone)
        const spliceIn = async (children: PlanStep[]): Promise<void> => {
          steps.splice((indexOf.get(step.id) as number) + 1 + steps.filter((s) => parentOf.get(s.id) === step.id).length, 0, ...children)
          reindex()
          for (const c of children) parentOf.set(c.id, step.id)
          for (const c of children) {
            const run = await prepare(c, indexOf.get(c.id) as number)
            if (run) await run()
          }
        }
        await spliceIn(readSteps(step.id, customers, inputs.skip, week))
        const facts = factsFrom(step.id, customers, inputs.skip, (id) => records.get(id))
        const res = expandReminders({ stepId: step.id, inputs, facts, runDrafts: new Set(input.reminders?.draftIds ?? []) })
        found(res.record)
        finish()
        await spliceIn(res.children)
        if (res.children.some((c) => records.get(c.id)?.status === 'awaiting_confirmation')) {
          held.unshift({ id: step.id, actionId: REMINDERS_ID, args: { expanded: res.record }, dependsOn: [] })
        }
      }

      for (const w of waves) {
        if (w.kind === 'single' && w.step.actionId === FAN_OUT_ID) {
          await fanOut(w.step)
          continue
        }
        if (w.kind === 'single' && w.step.actionId === REMINDERS_ID) {
          await reminders(w.step)
          continue
        }
        if (w.kind === 'single') {
          const run = await prepare(w.step, indexOf.get(w.step.id) as number)
          if (run) await run()
          continue
        }
        const thunks: Array<() => Promise<void>> = []
        const thunkRecs: StepRecord[] = []
        for (const s of w.steps) {
          const run = await prepare(s, indexOf.get(s.id) as number)
          if (run) {
            thunks.push(run)
            thunkRecs.push(records.get(s.id) as StepRecord)
          }
        }
        const settled = await runPool(thunks, readLimit, input.signal, pool)
        // A read that never started because the turn was aborted must say so, not fail without a reason.
        settled.forEach((r, i) => {
          const rec = thunkRecs[i] as StepRecord
          if (r.status === 'rejected' && !rec.reason) Object.assign(rec, { status: 'failed', errorCode: 'aborted', reason: 'The request was cancelled before this read ran.' })
        })
      }

      settle()

      // Context: ids seen, last selection and outputs. Only ids and counts are kept.
      const next: ConversationContext = { ...ctx, revision: ctx.revision + 1, pending, selected: { ...ctx.selected }, lastOutputs: { ...ctx.lastOutputs }, seenIds: [...ctx.seenIds] }
      for (const r of records.values()) {
        if (r.status !== 'succeeded' || r.output === undefined) continue
        const ids = collectIds(r.output)
        next.seenIds.push(...ids)
        const items = isObj(r.output) && Array.isArray(r.output.items) ? r.output.items : undefined
        next.lastOutputs[r.actionId] = { ids: ids.slice(0, 10), count: items ? items.length : 1 }
        if (isObj(r.output) && typeof r.output.id === 'string') next.selected[r.actionId.split('.')[0] as string] = r.output.id
      }
      const heldIds = new Set(held.map((h) => h.id))
      return {
        steps: [...records.values()],
        ctx: next,
        stats: { waves: waves.length, maxParallel: pool.maxInFlight, readLimit, ...(readCache && input.flags?.dataCache ? { cache: cacheStats } : {}) },
        ...(held.length ? { held: { plan: { kind: 'plan' as const, steps: held.map((h) => ({ ...h, dependsOn: h.dependsOn.filter((d) => heldIds.has(d)) })) }, scope: heldScope } } : {}),
      }
    },
  }
}

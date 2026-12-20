import { performance } from 'node:perf_hooks'
import type { ScopeStep } from '../domain/policy.js'
import type { Dispatcher } from '../registry/dispatcher.js'
import { createExecutionContext } from '../registry/context.js'
import { isMutating } from '../registry/ids.js'
import type { Registry } from '../registry/registry.js'
import type { Actor, VerifyHint } from '../registry/types.js'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { canonicalJson } from '../storage/stateHash.js'
import type { ConfirmationGrant } from './confirmGrant.js'
import { type OperationRepo, confirmedKey, operationKey } from './operations.js'
import { effectAllowed, isRef, parseRef, readRef } from './planValidator.js'
import { toStepView } from './reporter.js'
import { scopeStepOf } from './scope.js'
import { maskPii } from './trace.js'
import type { ConversationContext, ExecEvent, Outcome, Plan, PlanStep, StepRecord } from './types.js'

export interface ExecInput {
  plan: Plan
  conversationId: string
  requestId: string
  ctx: ConversationContext
  actor?: Actor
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
  /** Called synchronously around each step, in order. A throwing hook never breaks the run. */
  onEvent?: (e: ExecEvent) => void
}
export interface ExecResult {
  steps: StepRecord[]
  ctx: ConversationContext
  /** Steps that wait for approval, with resolved args, and their scope. */
  held?: { plan: Plan; scope: ScopeStep[] }
}
export interface Executor {
  run(input: ExecInput): Promise<ExecResult>
}

const SKIP_REASON = 'A step it depends on did not finish.'
const MAX_IDS = 25

/** Orders steps so each runs after its dependencies. Ties keep the plan order. */
function order(steps: readonly PlanStep[]): PlanStep[] {
  const done = new Set<string>()
  const out: PlanStep[] = []
  const rest = [...steps]
  while (rest.length) {
    const i = rest.findIndex((s) => s.dependsOn.every((d) => done.has(d)))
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

export function createExecutor(deps: { registry: Registry; dispatcher: Dispatcher; ops: OperationRepo; db: Db; clock: Clock }): Executor {
  const { registry, dispatcher, ops, db, clock } = deps

  return {
    async run({ plan, conversationId, requestId, ctx, actor, mode = 'turn', confirmation, decide, guard, onEvent }) {
      const steps = order(plan.steps ?? [])
      const records = new Map<string, StepRecord>()
      let pending: ConversationContext['pending']
      let sub = 0
      const exec = (suffix: string) =>
        createExecutionContext({ storage: db, clock, requestId: `${requestId}:${suffix}:${++sub}`, actor, confirmation: confirmation?.grant })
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

      async function runWrite(step: PlanStep, hint: VerifyHint | undefined, args: Record<string, unknown>, rec: StepRecord): Promise<void> {
        const key = confirmation
          ? confirmedKey({ conversationId, confirmationId: confirmation.id, stepId: step.id, actionId: step.actionId, target: (rec.targets ?? []).join(','), args })
          : operationKey(conversationId, step.actionId, args)
        const meta = confirmation ? { planRevision: confirmation.revision, confirmationId: confirmation.id, targetId: (rec.targets ?? []).join(',') || undefined } : undefined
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
        const r = await dispatcher.dispatch(step.actionId, sendArgs, exec(step.id))
        if (r.ok) {
          ops.complete(conversationId, key, r.output)
          if (!hint) return succeed(r.output, 'written', 'not_available')
          const rb = await readBack(hint, r.output, step.id)
          if (rb !== undefined && matches(hint, r.output, rb)) return succeed(rb, 'written', 'yes')
          Object.assign(rec, { status: 'failed', verified: 'no', reason: 'The change could not be confirmed by a separate read.', output: r.output })
          return
        }
        const e = r.error
        const definite = e.code === 'input_invalid' || e.code === 'unknown_action' || e.code === 'permission_denied' || e.code === 'confirmation_required' || e.reason !== undefined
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
          const existing = await findExisting(hint, args, step.id)
          if (existing) {
            ops.complete(conversationId, key, existing)
            return succeed(existing, 'written', 'yes')
          }
        }
        if (definite) ops.release(conversationId, key)
        const fields = e.issues?.map((i) => i.path).filter(Boolean).join(', ')
        Object.assign(rec, {
          status: 'failed',
          errorCode: e.code,
          reason: fields ? `${e.message} Check: ${fields}.` : e.message,
          mayHaveCommitted: e.mayHaveCommitted ?? false,
        })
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

      for (const [i, step] of steps.entries()) {
        const entry = registry.get(step.actionId)
        const t0 = performance.now()
        const rec: StepRecord = { id: step.id, actionId: step.actionId, name: entry?.summary.name ?? step.actionId, status: 'failed', verified: 'not_available' }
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
          continue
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
          continue
        }
        if (step.dependsOn.some((d) => records.get(d)?.status !== 'succeeded')) {
          Object.assign(rec, { status: 'skipped', reason: SKIP_REASON })
          finish()
          continue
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
            continue
          }
          if (!effectAllowed(entry.summary.effects)) {
            Object.assign(rec, { status: 'blocked', reason: 'This action needs confirmation. Nothing was changed.' })
            finish()
            continue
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
          continue
        }
        rec.args = args

        if (isMutating(entry.summary.effects)) {
          const barred = guard?.(step.actionId, args)
          if (barred) {
            Object.assign(rec, { status: 'skipped', reason: barred })
            finish()
            continue
          }
          if (confirmation) {
            const { targets } = scopeStepOf(entry, step, args)
            rec.targets = targets
            const gone = targets.filter((t) => !confirmation.allowedTargets.has(t) || confirmation.skipped.has(t))
            if (targets.length > 0 && gone.length === targets.length) {
              const why = gone.map((t) => confirmation.skipped.get(t)).find(Boolean)
              Object.assign(rec, { status: 'skipped', reason: why ?? 'This record was not part of the approved list.' })
              finish()
              continue
            }
          }
          await runWrite(step, entry.action.verify, args, rec)
        } else {
          const r = await dispatcher.dispatch(step.actionId, args, exec(step.id))
          if (r.ok) Object.assign(rec, { status: 'succeeded', outcome: 'found', output: r.output, summary: summarize(r.output) })
          else {
            const fields = r.error.issues?.map((i) => i.path).filter(Boolean).join(', ')
            Object.assign(rec, { status: 'failed', errorCode: r.error.code, reason: fields ? `${r.error.message} Check: ${fields}.` : r.error.message })
          }
        }
        finish()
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
        ...(held.length ? { held: { plan: { kind: 'plan' as const, steps: held.map((h) => ({ ...h, dependsOn: h.dependsOn.filter((d) => heldIds.has(d)) })) }, scope: heldScope } } : {}),
      }
    },
  }
}

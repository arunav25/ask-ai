import { randomUUID } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import { type GateReason, classify } from '../domain/policy.js'
import { AppError } from '../errors.js'
import { createExecutionContext, DEFAULT_ACTOR, DEFAULT_WORKSPACE } from '../registry/context.js'
import type { Workspace } from '../registry/types.js'
import type { Dispatcher } from '../registry/dispatcher.js'
import type { Registry } from '../registry/registry.js'
import type { Actor } from '../registry/types.js'
import type { Clock } from '../runtime.js'
import type { ConversationRepo, Message } from '../storage/conversationRepo.js'
import type { Db } from '../storage/db.js'
import { type ConfirmationRepo, type ConfirmationRow, newToken } from './confirmations.js'
import { chainGuards, ownerGuard } from './ownerGuard.js'
import { recordRun, refersToRun, scopeGuard } from './planFrame.js'
import { mintGrant } from './confirmGrant.js'
import type { ContextRepo } from './context.js'
import { type Executor, SKIP_REASON } from './executor.js'
import { toStoredRun } from '../chat/runStore.js'
import { report, toRunView } from './reporter.js'
import { operationHash, scopeHash, scopeStepOf } from './scope.js'
import type { RecoverySettings, RunControl } from './recovery/runControl.js'
import type { OperationRepo } from './operations.js'
import type { TurnLock } from './turnLock.js'
import { type TraceRepo, type TraceView, maskPii, recoveryFields } from './trace.js'
import { FAN_OUT_ID, type ConfirmationView, type Plan, type RunView, type StepRecord } from './types.js'
import { FAN_OUT_NAME } from './derived.js'
import { REMINDERS_ID, REMINDERS_NAME } from './derivedReminders.js'
import type { ScopeStep } from '../domain/policy.js'

/** Server-side actor of a request. Never read from the body, a header or the query. */
export type ActorResolver = (req: FastifyRequest) => Actor
export const defaultActorResolver: ActorResolver = () => DEFAULT_ACTOR

export interface Prepared {
  view: ConfirmationView
  /** Stores the confirmation. The caller runs it inside the transaction that saves the turn. */
  persist(): void
}
export interface ConfirmService {
  /** Builds the preview and token of a held plan. Makes reads only, no model call. */
  prepare(a: { conversationId: string; actor: Actor; revision: number; requestId: string; held: { plan: Plan; scope: ScopeStep[] } }): Promise<Prepared>
  approve(a: { id: string; conversationId: string; token: string; actor: Actor }): Promise<{ run: RunView; assistantMessage: Message; replayed: boolean }>
  decline(a: { id: string; conversationId: string; token: string; actor: Actor }): Promise<{ run: RunView; assistantMessage: Message }>
  /** The pending confirmation of a conversation with a new token, or null. */
  restore(a: { conversationId: string; actor: Actor }): ConfirmationView | null
  /** Runs only the failed steps that may be retried. Succeeded steps replay by key and write nothing. */
  retryFailed(a: { id: string; conversationId: string; actor: Actor }): Promise<{ run: RunView; assistantMessage: Message; retried: number }>
  /** Continues an approved run that stopped midway (a restart or a crash). Done steps are not written again. */
  resume(a: { id: string; conversationId: string; actor: Actor }): Promise<{ run: RunView; assistantMessage: Message }>
  /** Read only. Never dispatches. */
  status(a: { id: string; conversationId: string; actor: Actor }): RunStatusView
}
export interface RunStatusView {
  state: 'running' | 'interrupted' | 'finished'
  run?: RunView
  steps: Array<{ id: string; name: string; state: 'done' | 'not_run' | 'unknown' }>
}

const forbidden = () => new AppError('confirmation_forbidden', 'This confirmation is not yours or the token is wrong.', 403)
const stale = () => new AppError('stale_confirmation', 'The plan changed after this preview. Ask again to get a new preview.', 409)

const rawId = (target: string): string => target.slice(target.indexOf(':') + 1)

export function createConfirmService(deps: {
  db: Db
  clock: Clock
  registry: Registry
  dispatcher: Dispatcher
  executor: Executor
  confirmations: ConfirmationRepo
  contexts: ContextRepo
  traces: TraceRepo
  repo: ConversationRepo
  lock: TurnLock
  control?: RunControl
  recovery?: RecoverySettings
  ops?: OperationRepo
  /** The workspace every read, write and rep check of a confirmed run is scoped to. Defaults to the default workspace. */
  workspace?: Workspace
  cfg: Pick<Config, 'ASK_AI_BULK_THRESHOLD' | 'ASK_AI_CONFIRMATION_TTL_MS' | 'ASK_AI_MAX_CONFIRM_TARGETS'>
}): ConfirmService {
  const { db, clock, registry, dispatcher, executor, confirmations, contexts, traces, repo, lock, cfg, control, recovery, ops } = deps
  const workspace = deps.workspace ?? DEFAULT_WORKSPACE
  const policyCfg = { bulkThreshold: cfg.ASK_AI_BULK_THRESHOLD, maxTargets: cfg.ASK_AI_MAX_CONFIRM_TARGETS }

  /** The hint of the action that owns a target, found through the plan. */
  const hintsOf = (plan: Plan) => {
    const byTarget = new Map<string, NonNullable<ReturnType<typeof registry.get>>['action']['scope']>()
    for (const s of plan.steps ?? []) {
      const e = registry.get(s.actionId)
      if (!e?.action.scope?.describe) continue
      for (const t of scopeStepOf(e, s, s.args).targets) if (!byTarget.has(t)) byTarget.set(t, e.action.scope)
    }
    return byTarget
  }

  /** Reads one record through the hint. Undefined when the read fails (the record is gone). */
  async function readTarget(hint: NonNullable<ReturnType<typeof hintsOf> extends Map<string, infer H> ? H : never>, target: string, actor: Actor, requestId: string) {
    const d = hint?.describe
    if (!d) return undefined
    const r = await dispatcher.dispatch(d.readActionId, d.readInput(rawId(target)), createExecutionContext({ storage: db, clock, requestId, actor, workspace }))
    return r.ok ? { output: r.output, label: String(d.label(r.output)), matches: d.matches ? d.matches(r.output) : true } : null
  }

  function operationText(plan: Plan, scope: ScopeStep[]): string {
    const counts = new Map<string, number>()
    for (const s of scope) counts.set(s.actionId, (counts.get(s.actionId) ?? 0) + Math.max(1, s.targets.length))
    return [...counts].map(([id, n]) => `${registry.get(id)?.summary.name ?? id}: ${n} record${n === 1 ? '' : 's'}`).join('; ') || `${plan.steps?.length ?? 0} steps`
  }

  async function build(a: { conversationId: string; actor: Actor; revision: number; requestId: string; held: { plan: Plan; scope: ScopeStep[] } }): Promise<{ row: ConfirmationRow; token: string }> {
    const { plan, scope } = a.held
    const ids = [...new Set(scope.flatMap((s) => s.targets))].sort()
    const cls = classify(scope, policyCfg)
    const hints = hintsOf(plan)
    const examples: ConfirmationView['examples'] = []
    for (const t of ids.slice(0, 5)) {
      const r = hints.get(t) ? await readTarget(hints.get(t) as never, t, a.actor, `${a.requestId}:preview`) : undefined
      examples.push({ id: rawId(t), label: maskPii(r ? r.label : rawId(t)) as string })
    }
    const id = randomUUID()
    const token = newToken()
    const expiresAt = new Date(clock.now().getTime() + cfg.ASK_AI_CONFIRMATION_TTL_MS).toISOString()
    const reasons: GateReason[] = cls.reasons.length ? cls.reasons : ['bulk']
    // J4: the list code computed. It is read from the steps that run, so the preview and the execution cannot differ.
    const fanOut = (plan.steps ?? []).some((s) => s.actionId === FAN_OUT_ID)
    const assignments = fanOut
      ? (plan.steps ?? []).flatMap((s) => (s.actionId === 'M03.A05' && typeof s.args.leadId === 'string' && typeof s.args.ownerId === 'string' ? [{ leadId: s.args.leadId, ownerId: s.args.ownerId }] : []))
      : undefined
    const preview: ConfirmationView = {
      id,
      status: 'pending',
      operation: operationText(plan, scope),
      reasons,
      count: cls.affectedCount,
      examples,
      unknownScope: scope.some((s) => s.unknownScope),
      ...(assignments ? { assignments } : {}),
      expiresAt,
    }
    const row: ConfirmationRow = {
      id,
      conversationId: a.conversationId,
      actorId: a.actor.id,
      revision: a.revision,
      operationHash: operationHash((plan.steps ?? []).map((s) => ({ actionId: s.actionId, args: s.args }))),
      scopeHash: scopeHash(ids),
      scopeIds: ids,
      plan,
      preview,
      status: 'pending',
      attempts: 0,
      createdAt: clock.now().toISOString(),
      expiresAt,
    }
    return { row, token }
  }

  const persistOf = (row: ConfirmationRow, token: string) => () => {
    confirmations.create(
      { id: row.id, conversationId: row.conversationId, actorId: row.actorId, revision: row.revision, operationHash: row.operationHash, scopeHash: row.scopeHash, scopeIds: row.scopeIds, plan: row.plan, preview: row.preview, expiresAt: row.expiresAt },
      token,
    )
  }

  /** Common checks of approve and decline. Returns the row while it is still pending or approved. */
  function load(a: { id: string; conversationId: string; token: string; actor: Actor }): ConfirmationRow {
    const row = confirmations.get(a.id)
    if (!row) throw forbidden()
    // One answer for another conversation, another actor and a wrong token, so ids cannot be probed.
    if (row.conversationId !== a.conversationId || row.actorId !== a.actor.id) throw forbidden()
    if (!confirmations.verifyToken(a.id, a.token)) throw forbidden()
    return row
  }

  function expireIfDue(row: ConfirmationRow): void {
    if (clock.now().toISOString() >= row.expiresAt && row.status === 'pending') {
      confirmations.transition(row.id, 'pending', 'expired', { decidedAt: clock.now().toISOString() })
      throw new AppError('confirmation_expired', 'This confirmation expired. Ask again to get a new preview.', 410)
    }
    if (row.status === 'expired') throw new AppError('confirmation_expired', 'This confirmation expired. Ask again to get a new preview.', 410)
  }

  const guardRevision = (row: ConfirmationRow, revision: number): void => {
    if (revision !== row.revision) {
      confirmations.transition(row.id, 'pending', 'superseded', { decidedAt: clock.now().toISOString() })
      throw stale()
    }
  }

  function stepRecords(plan: Plan, status: StepRecord['status'], reason?: string): StepRecord[] {
    return (plan.steps ?? []).map((s) => {
      const e = registry.get(s.actionId)
      return { id: s.id, actionId: s.actionId, name: e?.summary.name ?? (s.actionId === FAN_OUT_ID ? FAN_OUT_NAME : s.actionId === REMINDERS_ID ? REMINDERS_NAME : s.actionId), status, verified: 'not_available', reason, targets: e ? scopeStepOf(e, s, s.args).targets : [] }
    })
  }


  /** Runs the held plan of an approved confirmation and stores the result. Same keys on every call, so no write repeats. */
  async function runConfirmed(
    row: ConfirmationRow,
    a: { conversationId: string; actor: Actor },
    ctx: ReturnType<ContextRepo['load']>,
    skipped: Map<string, string>,
    opts: { carry?: Map<string, StepRecord>; traceSuffix?: string; previous?: RunView } = {},
  ): Promise<{ run: RunView; assistantMessage: Message }> {
    const grant = mintGrant({ confirmationId: row.id, actionIds: (row.plan.steps ?? []).map((s) => s.actionId) })
    const requestId = `confirm-${row.id}${opts.traceSuffix ?? ''}`
    const t0 = performance.now()
    const active = control?.begin(a.conversationId)
    let res: Awaited<ReturnType<typeof executor.run>>
    try {
    res = await executor.run({
      plan: row.plan,
      conversationId: a.conversationId,
      requestId,
      ctx,
      actor: a.actor,
      workspace,
      mode: 'confirmed',
      guard: chainGuards(scopeGuard(ctx.frame, { runOnly: refersToRun(ctx.frame, row.plan) && !(row.plan.steps ?? []).some((s) => s.actionId === 'M06.A01') }), ownerGuard(db, clock, workspace.id)),
      confirmation: { id: row.id, grant, revision: row.revision, allowedTargets: new Set(row.scopeIds), skipped },
      signal: active?.signal,
      limits: recovery?.limits(),
      sleep: recovery?.sleep,
      carry: opts.carry,
    })
    } finally {
      active?.end()
    }
    if (opts.previous) keepEarlierOutcomes(res.steps, opts.previous)
    const rep = report(row.plan, res.steps)
    const run: RunView = { ...toRunView(rep.status, res.steps, requestId), confirmationId: row.id }
    const trace: TraceView = {
      id: requestId,
      userMessageId: `confirm:${row.id}`,
      status: rep.status,
      createdAt: clock.now().toISOString(),
      retrieval: { indexVersion: '', budget: 0, candidates: [], noMatch: false },
      selected: [...new Set((row.plan.steps ?? []).map((s) => s.actionId))],
      planner: { calls: 0, repairs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, latencyMs: 0, promptBytes: 0 },
      steps: res.steps.map((s) => ({
        id: s.id,
        actionId: s.actionId,
        status: s.status,
        outcome: s.outcome,
        verified: s.verified,
        args: maskPii(s.args ?? null),
        reason: s.reason === undefined ? undefined : (maskPii(s.reason) as string),
        durationMs: s.durationMs,
        mayHaveCommitted: s.mayHaveCommitted,
        ...recoveryFields(s),
        confirmationId: row.id,
      })),
      timings: { retrievalMs: 0, planMs: 0, executeMs: Math.round(performance.now() - t0), totalMs: Math.round(performance.now() - t0) },
      confirmation: { id: row.id, event: 'approved', revision: row.revision, count: row.scopeIds.length, skipped: skipped.size },
    }
    const assistantMessage = db.transaction(() => {
      const m = repo.appendMessage(a.conversationId, 'assistant', rep.text, toStoredRun(run))
      if (!confirmations.finish(row.id, { run, message: m })) confirmations.saveResult(row.id, { run, message: m })
      const frame = res.ctx.frame ?? ctx.frame
      contexts.save(frame ? { ...res.ctx, frame: recordRun(frame, res.steps) } : res.ctx)
      traces.save(a.conversationId, trace)
      return m
    })
    return { run, assistantMessage }
  }

  /** A step that already succeeded replays on a retry. Keep what the first run reported, not "already done". */
  function keepEarlierOutcomes(steps: StepRecord[], previous: RunView): void {
    const before = new Map(previous.steps.map((p) => [p.id, p]))
    for (const r of steps) {
      const p = before.get(r.id)
      if (r.outcome === 'replayed' && p?.status === 'succeeded' && p.outcome) r.outcome = p.outcome
    }
  }

  /** Same answer for a missing row, another conversation and another actor, so ids cannot be probed. */
  function owned(a: { id: string; conversationId: string; actor: Actor }): ConfirmationRow {
    const row = confirmations.get(a.id)
    if (!row) throw forbidden()
    if (row.conversationId !== a.conversationId || row.actorId !== a.actor.id) throw forbidden()
    return row
  }

  return {
    async prepare(a) {
      const { row, token } = await build(a)
      return { view: { ...row.preview, token }, persist: persistOf(row, token) }
    },

    approve(a) {
      return lock.run(a.conversationId, async () => {
        let row = load(a)
        if (row.status === 'consumed' && row.result) return { run: row.result.run, assistantMessage: row.result.message, replayed: true }
        if (row.status === 'declined') throw new AppError('confirmation_decided', 'This confirmation was declined.', 409)
        if (row.status === 'superseded') throw stale()
        expireIfDue(row)
        const ctx = contexts.load(a.conversationId)
        if (row.status === 'pending') {
          guardRevision(row, ctx.revision)
          if (!confirmations.transition(row.id, 'pending', 'approved', { approvedAt: clock.now().toISOString() })) {
            throw new AppError('confirmation_in_progress', 'This confirmation is being decided.', 409)
          }
          row = confirmations.get(row.id) as ConfirmationRow
        } else if (row.status !== 'approved') {
          throw new AppError('confirmation_decided', 'This confirmation is already decided.', 409)
        }
        // An approved row without a result is a run that stopped midway. It resumes with the same keys.

        // Recheck scope. Only recorded ids can run. Records that vanished or changed are skipped.
        const skipped = new Map<string, string>()
        const hints = hintsOf(row.plan)
        for (const t of row.scopeIds) {
          const h = hints.get(t)
          if (!h) continue
          const r = await readTarget(h as never, t, a.actor, `confirm-${row.id}:recheck`)
          if (r === null) skipped.set(t, 'This record no longer exists.')
          else if (r && !r.matches) skipped.set(t, 'This record changed since the preview and no longer fits the operation.')
        }
        if (row.scopeIds.length > 0 && skipped.size / row.scopeIds.length > 0.5) {
          confirmations.transition(row.id, 'approved', 'superseded', { decidedAt: clock.now().toISOString() })
          const rest: Plan = {
            kind: 'plan',
            steps: (row.plan.steps ?? []).filter((s) => {
              const e = registry.get(s.actionId)
              const t = e ? scopeStepOf(e, s, s.args).targets : []
              return t.length === 0 || t.some((x) => !skipped.has(x))
            }),
          }
          let confirmation: ConfirmationView | undefined
          if (rest.steps?.length) {
            const scope = rest.steps.flatMap((s) => {
              const e = registry.get(s.actionId)
              return e ? [scopeStepOf(e, s, s.args)] : []
            })
            const revision = ctx.revision + 1
            const { row: fresh, token } = await build({ conversationId: a.conversationId, actor: a.actor, revision, requestId: `confirm-${row.id}`, held: { plan: rest, scope } })
            db.transaction(() => {
              contexts.save({ ...ctx, revision })
              persistOf(fresh, token)()
            })
            confirmation = { ...fresh.preview, token }
          }
          throw new AppError('scope_changed', 'Most of the records changed since the preview. Nothing was done. Review the new preview.', 409, { confirmation })
        }

        const { run, assistantMessage } = await runConfirmed(row, a, ctx, skipped)
        return { run, assistantMessage, replayed: false }
      })
    },

    decline(a) {
      return lock.run(a.conversationId, async () => {
        const row = load(a)
        if (row.status === 'declined' && row.result) return { run: row.result.run, assistantMessage: row.result.message }
        if (row.status === 'consumed' || row.status === 'approved') throw new AppError('confirmation_decided', 'This confirmation was already approved.', 409)
        if (row.status === 'superseded') throw stale()
        expireIfDue(row)
        guardRevision(row, contexts.load(a.conversationId).revision)
        const requestId = `confirm-${row.id}`
        const steps = stepRecords(row.plan, 'declined', 'Declined by you.')
        const run = toRunView('declined', steps, requestId)
        const assistantMessage = db.transaction(() => {
          if (!confirmations.transition(row.id, 'pending', 'declined', { decidedAt: clock.now().toISOString() })) {
            throw new AppError('confirmation_in_progress', 'This confirmation is being decided.', 409)
          }
          const m = repo.appendMessage(a.conversationId, 'assistant', 'Nothing was changed.', toStoredRun(run))
          confirmations.saveResult(row.id, { run, message: m })
          return m
        })
        return { run, assistantMessage }
      })
    },

    retryFailed(a) {
      return lock.run(a.conversationId, async () => {
        const row = owned(a)
        if (row.status === 'declined' || row.status === 'pending' || row.status === 'expired' || row.status === 'superseded') throw new AppError('confirmation_decided', 'This confirmation was not approved. There is nothing to retry.', 409)
        if (row.status === 'approved' && !row.result) throw new AppError('run_in_progress', 'This run stopped midway. Use resume instead.', 409)
        const previous = row.result?.run
        if (!previous) throw new AppError('confirmation_decided', 'This confirmation has no run to retry.', 409)
        const eligible = previous.steps.filter((s) => (s.status === 'failed' || s.status === 'cancelled') && s.retryable === true)
        if (eligible.length === 0) throw new AppError('nothing_to_retry', 'No failed step can be retried safely. Review the reasons and ask again.', 409)
        const ids = new Set(eligible.map((s) => s.id))
        // Only eligible failures and steps skipped for a failed dependency run again. Succeeded steps replay by key.
        // Every other step (failed for good, skipped for scope, blocked, declined, needs input) keeps its status, so the
        // retry never writes outside the scope the user approved.
        const carry = new Map<string, StepRecord>()
        const skipped = new Map<string, string>()
        for (const s of previous.steps) {
          if (ids.has(s.id) || s.status === 'succeeded') continue
          if (s.status === 'skipped' && s.reason === SKIP_REASON) continue
          carry.set(s.id, { id: s.id, actionId: s.actionId, name: s.name, status: s.status, verified: s.verified, reason: s.reason, errorClass: s.errorClass, attempts: s.attempts, unconfirmed: s.unconfirmed, targets: s.targets })
          if (s.status === 'skipped') for (const t of s.targets ?? []) skipped.set(t, s.reason ?? 'This record was skipped in the first run.')
        }
        const ctx = contexts.load(a.conversationId)
        // Only targets of retried steps are rechecked. Records the first run changed no longer "fit" and must not be skipped.
        const hints = hintsOf(row.plan)
        const retryTargets = new Set(eligible.flatMap((s) => s.targets ?? []))
        for (const t of retryTargets) {
          const h = hints.get(t)
          if (!h) continue
          const r = await readTarget(h as never, t, a.actor, `confirm-${row.id}:retry-recheck`)
          if (r === null) skipped.set(t, 'This record no longer exists.')
          else if (r && !r.matches) skipped.set(t, 'This record changed since the preview and no longer fits the operation.')
        }
        const n = Number(/:r(\d+)$/.exec(previous.traceId)?.[1] ?? 0) + 1
        const out = await runConfirmed(row, a, ctx, skipped, { carry, traceSuffix: `:r${n}`, previous })
        return { ...out, retried: eligible.length }
      })
    },

    resume(a) {
      return lock.run(a.conversationId, async () => {
        const row = owned(a)
        if (row.status === 'consumed' && row.result) return { run: row.result.run, assistantMessage: row.result.message }
        if (row.status !== 'approved') throw new AppError('confirmation_decided', 'This confirmation was not approved. There is nothing to resume.', 409)
        const ctx = contexts.load(a.conversationId)
        guardRevision(row, ctx.revision)
        // Targets of writes that already committed no longer "fit" the operation. Do not recheck them: replay by key.
        const done = new Set((ops?.byConfirmation(row.id) ?? []).filter((o) => o.state === 'done').flatMap((o) => (o.targetId ? [o.targetId] : [])))
        const skipped = new Map<string, string>()
        const hints = hintsOf(row.plan)
        for (const t of row.scopeIds) {
          const h = hints.get(t)
          if (!h || done.has(t)) continue
          const r = await readTarget(h as never, t, a.actor, `confirm-${row.id}:resume-recheck`)
          if (r === null) skipped.set(t, 'This record no longer exists.')
          else if (r && !r.matches) skipped.set(t, 'This record changed since the preview and no longer fits the operation.')
        }
        return runConfirmed(row, a, ctx, skipped)
      })
    },

    status(a) {
      const row = owned(a)
      if (row.result) return { state: 'finished', run: row.result.run, steps: row.result.run.steps.map((s) => ({ id: s.id, name: s.name, state: s.status === 'succeeded' ? ('done' as const) : s.status === 'failed' || s.unconfirmed ? ('unknown' as const) : ('not_run' as const) })) }
      const logged = new Map((ops?.byConfirmation(row.id) ?? []).filter((o) => o.stepId).map((o) => [o.stepId as string, o]))
      const steps = (row.plan.steps ?? []).map((s) => {
        const o = logged.get(s.id)
        const state: 'done' | 'not_run' | 'unknown' = !o ? 'not_run' : o.state === 'done' ? 'done' : 'unknown'
        return { id: s.id, name: registry.get(s.actionId)?.summary.name ?? s.actionId, state }
      })
      return { state: row.status === 'approved' ? 'interrupted' : 'running', steps }
    },

    restore(a) {
      const row = confirmations.pendingFor(a.conversationId)
      if (!row) return null
      if (row.actorId !== a.actor.id) throw forbidden()
      if (contexts.load(a.conversationId).revision !== row.revision) {
        confirmations.transition(row.id, 'pending', 'superseded', { decidedAt: clock.now().toISOString() })
        return null
      }
      return { ...row.preview, token: confirmations.rotateToken(row.id) }
    },
  }
}

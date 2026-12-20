import { randomUUID } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import { type GateReason, classify } from '../domain/policy.js'
import { AppError } from '../errors.js'
import { createExecutionContext, DEFAULT_ACTOR } from '../registry/context.js'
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
import type { Executor } from './executor.js'
import { toStoredRun } from '../chat/runStore.js'
import { report, toRunView } from './reporter.js'
import { operationHash, scopeHash, scopeStepOf } from './scope.js'
import type { TurnLock } from './turnLock.js'
import { type TraceRepo, type TraceView, maskPii } from './trace.js'
import { FAN_OUT_ID, type ConfirmationView, type Plan, type RunView, type StepRecord } from './types.js'
import { FAN_OUT_NAME } from './derived.js'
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
  cfg: Pick<Config, 'ASK_AI_BULK_THRESHOLD' | 'ASK_AI_CONFIRMATION_TTL_MS' | 'ASK_AI_MAX_CONFIRM_TARGETS'>
}): ConfirmService {
  const { db, clock, registry, dispatcher, executor, confirmations, contexts, traces, repo, lock, cfg } = deps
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
    const r = await dispatcher.dispatch(d.readActionId, d.readInput(rawId(target)), createExecutionContext({ storage: db, clock, requestId, actor }))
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
    if (!row) throw new AppError('confirmation_not_found', 'Confirmation not found.', 404)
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
      return { id: s.id, actionId: s.actionId, name: e?.summary.name ?? (s.actionId === FAN_OUT_ID ? FAN_OUT_NAME : s.actionId), status, verified: 'not_available', reason, targets: e ? scopeStepOf(e, s, s.args).targets : [] }
    })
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

        const grant = mintGrant({ confirmationId: row.id, actionIds: (row.plan.steps ?? []).map((s) => s.actionId) })
        const requestId = `confirm-${row.id}`
        const t0 = performance.now()
        const res = await executor.run({
          plan: row.plan,
          conversationId: a.conversationId,
          requestId,
          ctx,
          actor: a.actor,
          mode: 'confirmed',
          guard: chainGuards(scopeGuard(ctx.frame, { runOnly: refersToRun(ctx.frame, row.plan) && !(row.plan.steps ?? []).some((s) => s.actionId === 'M06.A01') }), ownerGuard(db, clock)),
          confirmation: { id: row.id, grant, revision: row.revision, allowedTargets: new Set(row.scopeIds), skipped },
        })
        const rep = report(row.plan, res.steps)
        const run = toRunView(rep.status, res.steps, requestId)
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
            confirmationId: row.id,
          })),
          timings: { retrievalMs: 0, planMs: 0, executeMs: Math.round(performance.now() - t0), totalMs: Math.round(performance.now() - t0) },
          confirmation: { id: row.id, event: 'approved', revision: row.revision, count: row.scopeIds.length, skipped: skipped.size },
        }
        const assistantMessage = db.transaction(() => {
          const m = repo.appendMessage(a.conversationId, 'assistant', rep.text, toStoredRun(run))
          confirmations.finish(row.id, { run, message: m })
          const frame = res.ctx.frame ?? ctx.frame
          contexts.save(frame ? { ...res.ctx, frame: recordRun(frame, res.steps) } : res.ctx)
          traces.save(a.conversationId, trace)
          return m
        })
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

import { performance } from 'node:perf_hooks'
import type { Config } from '../config.js'
import { type LlmCallContext, LlmError, type LlmUsage } from '../llm/types.js'
import type { Registry } from '../registry/registry.js'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { workspaceDates, renderDates } from '../domain/dates.js'
import { POLICY, classify } from '../domain/policy.js'
import type { Workspace } from '../registry/types.js'
import { DEFAULT_WORKSPACE } from '../registry/context.js'
import { type PlanFrame, followUpMode, isReversal, mergeFrame, recordRun, refersToRun, renderFrame, scopeGuard } from './planFrame.js'
import { isMutating } from '../registry/ids.js'
import type { Actor } from '../registry/types.js'
import { DEFAULT_ACTOR } from '../registry/context.js'
import type { ConfirmService } from './confirmService.js'
import type { ConfirmationRepo } from './confirmations.js'
import { chainGuards, ownerGuard } from './ownerGuard.js'
import { scopeStepOf } from './scope.js'
import type { ContextRepo } from './context.js'
import { summarizeContext } from './context.js'
import type { Executor } from './executor.js'
import type { RecoverySettings } from './recovery/runControl.js'
import type { Planner } from './planner.js'
import { report, toRunView } from './reporter.js'
import type { Retrieval, Retriever } from './retrieval.js'
import type { CatalogCache } from './improved/catalogCache.js'
import type { ContextRetrieval, ContextRetriever } from './improved/contextRetriever.js'
import { type RetrievalOutcome, classifyNoMatch, uncertainty } from './improved/coverage.js'
import type { ReadCache } from './improved/dataCache.js'
import { BASELINE_FLAGS, type ImprovedFlags, type Tuning } from './improved/flags.js'
import { REMINDERS_NEEDS } from './derivedReminders.js'
import { assignTiers } from './improved/tiers.js'
import { type TraceRepo, type TraceView, maskPii, recoveryFields } from './trace.js'
import type { ConversationContext, Plan, RunView, StepRecord, TurnProgress } from './types.js'

export interface AgentTurnInput {
  conversationId: string
  userMessageId: string
  message: string
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  requestId: string
  actor?: Actor
  /** Defaults to the default workspace. */
  workspace?: Workspace
  signal?: AbortSignal
  call: LlmCallContext
  /** Server and test only. Never read from an HTTP request. Overrides the configured flags. */
  flags?: Partial<ImprovedFlags>
  /** Public progress events. Absent for plain JSON turns. */
  onEvent?: (e: TurnProgress) => void
}
export interface TurnOutcome {
  text: string
  run: RunView
  usage: LlmUsage & { calls: number; costUsd: number }
  latencyMs: number
  /** Set when the model never produced a usable plan. The ledger records the request as failed. */
  llmFailure?: { errorCode: LlmError['code']; capHit?: LlmError['info']['capHit'] }
  /** Saves context and trace. The caller runs it inside its own transaction. */
  commit(): void
}
export interface Agent {
  turn(input: AgentTurnInput): Promise<TurnOutcome>
}

export const RETRIEVAL_MISS_TEXT = "I could not find the right action for that. Nothing was changed. Try naming the record type and what you want done, for example 'find the contact Sarah Chen'."

/** Everything the improved path needs. Without it the agent runs the baseline only. */
export interface ImprovedDeps {
  catalog: CatalogCache
  contextRetriever: ContextRetriever
  readCache: ReadCache
  tuning: Tuning
  defaults: ImprovedFlags
}

export const INVALID_PLAN_TEXT = 'I could not build a safe plan for that request, so I did nothing. Please rephrase it or give more detail.'

const VAGUE_TIME = /\b(recent(ly)?|lately|a while (back|ago)|the other day|not long ago|some time ago)\b/i
const VAGUE_QUESTION = 'Which dates do you mean? Give a start and end date, or say "last week" or "this week", and tell me which leads and who should follow up.'
const ID_TOKEN = /[A-Za-z0-9_-]{3,64}/g

export function createAgent(deps: {
  db: Db
  clock: Clock
  registry: Registry
  retriever: Retriever
  planner: Planner
  executor: Executor
  recovery?: RecoverySettings
  contexts: ContextRepo
  traces: TraceRepo
  confirm: ConfirmService
  confirmations: ConfirmationRepo
  improved?: ImprovedDeps
  cfg: Pick<Config, 'ASK_AI_BULK_THRESHOLD' | 'ASK_AI_MAX_CONFIRM_TARGETS' | 'ASK_AI_RETRIEVAL_BUDGET' | 'ASK_AI_AGENT_MAX_STEPS' | 'ASK_AI_LLM_MAX_TOKENS' | 'ASK_AI_LLM_TIMEOUT_MS'>
}): Agent {
  const { cfg, clock } = deps
  return {
    async turn(input) {
      const t0 = performance.now()
      // Everything below reads and writes only this conversation's context.
      const ctx = deps.contexts.load(input.conversationId)
      const actor = input.actor ?? DEFAULT_ACTOR
      const pendingConf = deps.confirmations.pendingFor(input.conversationId)

      const userTexts = input.history.filter((m) => m.role === 'user').map((m) => m.content)
      const query = ctx.pending ? userTexts.slice(-3).join(' ') : input.message
      const pin = ctx.pending?.candidateActionIds ?? (pendingConf ? [...new Set([...(pendingConf.plan.steps ?? []).map((x) => x.actionId), ...(ctx.frame?.actions ?? [])])] : ctx.frame?.actions)
      const imp = deps.improved
      const flags: ImprovedFlags = imp ? { ...imp.defaults, ...Object.fromEntries(Object.entries(input.flags ?? {}).filter(([, v]) => v !== undefined)) } : { ...BASELINE_FLAGS }
      const tuning = imp?.tuning
      const useContextRetriever = !!imp && (flags.contextRetrieval || flags.boundedWidening)
      const catalog = imp && (useContextRetriever || flags.selectiveSchemas) ? imp.catalog.get(deps.registry, flags.catalogCache) : undefined
      let retrieval: Retrieval | ContextRetrieval
      const widening: NonNullable<TraceView['retrieval']['widening']> = []
      let moreIds: string[] = []
      if (imp && catalog && tuning && useContextRetriever) {
        const ask = (round: number) => imp.contextRetriever.retrieve(query, { budget: cfg.ASK_AI_RETRIEVAL_BUDGET, pin, ctx, round, catalog, boost: flags.contextRetrieval })
        let r = ask(0)
        if (flags.boundedWidening) {
          // Widen in bounded rounds while coverage is uncertain. No model call is used.
          for (let round = 1; round <= tuning.widenRounds; round++) {
            const triggers = uncertainty(r, tuning)
            if (!triggers.length) break
            const wider = ask(round)
            const have = new Set(r.candidates.map((c) => c.actionId))
            const added = wider.candidates.map((c) => c.actionId).filter((id) => !have.has(id))
            widening.push({ round, triggers: triggers.map((t) => t.kind), added })
            if (!added.length) break
            r = wider
          }
          const next = ask(widening.length + 1)
          const have = new Set(r.candidates.map((c) => c.actionId))
          moreIds = next.candidates.map((c) => c.actionId).filter((id) => !have.has(id)).slice(0, tuning.widenExtra)
        }
        retrieval = r
      } else {
        retrieval = deps.retriever.retrieve(query, { budget: cfg.ASK_AI_RETRIEVAL_BUDGET, pin })
      }
      const tRetrieval = performance.now()
      const shortlist = retrieval.candidates.map((c) => c.actionId)
      const ctxR = 'signals' in retrieval ? retrieval : undefined

      const mode = followUpMode(ctx.frame, pendingConf)
      // An unseeded data directory has no workspace row. Dates then fall back to UTC.
      const workspace = input.workspace ?? DEFAULT_WORKSPACE
      const tz = deps.db.get<{ timezone: string }>('SELECT timezone FROM workspace_settings WHERE id = ?', workspace.id)?.timezone ?? workspace.timezone
      const dates = workspaceDates(clock.now(), tz)
      const knownIds = new Set<string>([POLICY.defaultAssignTeamId, ...(ctx.frame?.exclusions ?? []), ...(ctx.frame?.run?.tasks ?? []).flatMap((t) => [t.taskId, t.leadId]), ...ctx.seenIds, ...Object.values(ctx.selected), ...(ctx.pending?.options ?? []).map((o) => o.id)])
      for (const t of userTexts) for (const m of t.match(ID_TOKEN) ?? []) knownIds.add(m)

      const base: Omit<TraceView, 'status' | 'steps' | 'planner' | 'timings'> = {
        id: input.requestId,
        userMessageId: input.userMessageId,
        createdAt: clock.now().toISOString(),
        retrieval: {
          indexVersion: retrieval.indexVersion,
          budget: cfg.ASK_AI_RETRIEVAL_BUDGET,
          candidates: retrieval.candidates.map((c) => ({ actionId: c.actionId, score: c.score })),
          noMatch: retrieval.noMatch,
          ...(ctxR ? { reasons: Object.fromEntries(ctxR.candidates.map((c) => [c.actionId, c.reasons])), signals: { topScore: ctxR.signals.topScore, secondScore: ctxR.signals.secondScore, missingModules: ctxR.signals.missingModules } } : {}),
          ...(widening.length ? { widening } : {}),
        },
        flags: { ...flags, ...(tuning ? { tuning: { fullSchemaK: tuning.fullSchemaK, widenRounds: tuning.widenRounds, readConcurrency: tuning.readConcurrency } } : {}) },
        selected: [],
      }
      const cacheStats = (): TraceView['cache'] => {
        const c = imp?.catalog.stats()
        const d = imp?.readCache.stats()
        return c && d ? { catalog: { hits: c.hits, misses: c.misses, rebuilds: c.rebuilds }, data: { hits: d.hits, misses: d.misses, invalidations: d.invalidations, populateRejected: d.populateRejected } } : undefined
      }
      const zero: LlmUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      // Nothing retrieved after widening. Report without a model call, and say which kind of failure it is.
      // Only for a first message. A short follow-up such as "do the same" has no content words of its own, so the planner sees it.
      if (imp && catalog && tuning && flags.boundedWidening && retrieval.noMatch && input.history.length <= 1) {
        const allowed = new Set(catalog.entries.keys())
        const verdict = classifyNoMatch(query, allowed, catalog, tuning)
        if (verdict !== 'defer') {
          const status = verdict === 'miss' ? 'retrieval_miss' : 'unsupported'
          const text = verdict === 'miss' ? RETRIEVAL_MISS_TEXT : report({ kind: 'unsupported' }, []).text
          const ms = Math.round(performance.now() - t0)
          const trace: TraceView = {
            ...base,
            status,
            planner: { calls: 0, repairs: 0, tokens: zero, costUsd: 0, latencyMs: 0, promptBytes: 0 },
            steps: [],
            retrievalOutcome: verdict,
            cache: cacheStats(),
            timings: { retrievalMs: Math.round(tRetrieval - t0), planMs: 0, executeMs: 0, totalMs: ms },
          }
          return {
            text,
            run: toRunView(status, [], trace.id),
            usage: { ...zero, calls: 0, costUsd: 0 },
            latencyMs: ms,
            commit: () => {
              deps.contexts.save(ctx)
              deps.traces.save(input.conversationId, trace)
            },
          }
        }
      }
      const tiers = imp && catalog && tuning && flags.selectiveSchemas ? assignTiers(retrieval as ContextRetrieval, tuning.fullSchemaK, new Set(pin ?? []), REMINDERS_NEEDS) : undefined

      const emit = (e: TurnProgress): void => {
        try {
          input.onEvent?.(e)
        } catch {
          // A subscriber error must never break a turn.
        }
      }
      emit({ type: 'phase', phase: 'planning' })
      let planned
      try {
        planned = await deps.planner.plan(
          {
            history: input.history,
            shortlist,
            contextText: [renderDates(dates), renderFrame(ctx.frame, mode), summarizeContext(ctx, pendingConf?.preview)].join('\n'),
            today: dates.today,
            env: { knownIds, maxSteps: cfg.ASK_AI_AGENT_MAX_STEPS, noCandidates: retrieval.noMatch },
            requestId: input.requestId,
            maxTokens: Math.min(cfg.ASK_AI_LLM_MAX_TOKENS, 800),
            timeoutMs: cfg.ASK_AI_LLM_TIMEOUT_MS,
            signal: input.signal,
            ...(tiers ? { tiers, catalog, moreIds } : {}),
          },
          input.call,
        )
      } catch (e) {
        const issues = e instanceof LlmError ? (e.info.issues ?? []) : []
        // An empty chat answer keeps its old meaning: a provider failure the caller maps to 502.
        const planInvalid = e instanceof LlmError && e.code === 'invalid_output' && issues.some((i) => i.code !== 'empty_answer')
        if (!planInvalid) throw e
        const info = (e as LlmError).info
        const usage = { ...(info.usage ?? zero), calls: info.calls ?? 0, costUsd: info.costUsd ?? 0 }
        const trace: TraceView = {
          ...base,
          status: 'invalid_plan',
          planner: { calls: usage.calls, repairs: Math.max(0, usage.calls - 1), tokens: info.usage ?? zero, costUsd: usage.costUsd, latencyMs: Math.round(performance.now() - tRetrieval), promptBytes: 0 },
          steps: [],
          timings: { retrievalMs: Math.round(tRetrieval - t0), planMs: Math.round(performance.now() - tRetrieval), executeMs: 0, totalMs: Math.round(performance.now() - t0) },
          issues: issues.map((i) => ({ code: i.code, path: i.path })),
        }
        return {
          text: INVALID_PLAN_TEXT,
          run: toRunView('invalid_plan', [], trace.id),
          usage,
          latencyMs: trace.timings.totalMs,
          llmFailure: { errorCode: 'invalid_output', capHit: info.capHit },
          commit: () => {
            deps.contexts.save({ ...ctx, pending: ctx.pending })
            deps.traces.save(input.conversationId, trace)
          },
        }
      }

      const tPlanned = performance.now()
      // The stored frame is applied by code: exclusions stay, task keys are fixed, follow-ups touch only the earlier run.
      const merged = mergeFrame(ctx.frame, planned.plan, input.conversationId, mode)
      // A vague timeframe is caught in code, not left to the model: one clarification, no writes. After the user answered, the question is not repeated.
      const vague = planned.plan.kind === 'plan' && !ctx.pending && !pendingConf && VAGUE_TIME.test(input.message) && (planned.plan.steps ?? []).some((s) => isMutating(deps.registry.get(s.actionId)?.summary.effects ?? []))
      const plan: Plan = vague ? { kind: 'clarify', question: VAGUE_QUESTION } : merged.plan
      let frame: PlanFrame = merged.frame
      const reversal = plan.kind === 'plan' && (plan.steps ?? []).some(isReversal)
      let steps: StepRecord[] = []
      let next: ConversationContext = ctx
      let execStats: TraceView['exec']
      let prepared: Awaited<ReturnType<ConfirmService['prepare']>> | undefined
      const policyCfg = { bulkThreshold: cfg.ASK_AI_BULK_THRESHOLD, maxTargets: cfg.ASK_AI_MAX_CONFIRM_TARGETS }
      if (plan.kind === 'plan') {
        emit({ type: 'phase', phase: 'executing' })
        const res = await deps.executor.run({
          onEvent: input.onEvent ? emit : undefined,
          plan,
          conversationId: input.conversationId,
          requestId: input.requestId,
          ctx,
          actor,
          workspace,
          exclusions: new Set(frame.exclusions),
          reminders: frame.reminders ? { skip: frame.reminders.skip, draftIds: frame.reminders.drafts.filter((d) => d.active).map((d) => d.emailId) } : undefined,
          guard: chainGuards(scopeGuard(frame, { runOnly: mode === 'followup_run' && refersToRun(ctx.frame, plan) }), ownerGuard(deps.db, clock, workspace.id)),
          // A reversal of earlier writes always asks first, however small it is.
          decide: (scope) => (reversal || classify(scope, policyCfg).needsConfirmation ? 'hold' : 'run'),
          flags: imp ? flags : undefined,
          readConcurrency: tuning?.readConcurrency,
          signal: input.signal,
          limits: deps.recovery?.limits(),
          sleep: deps.recovery?.sleep,
        })
        steps = res.steps
        next = res.ctx
        frame = recordRun(frame, steps)
        if (res.stats) execStats = { waves: res.stats.waves, maxParallel: res.stats.maxParallel, readLimit: res.stats.readLimit }
        if (res.held) {
          const cls = classify(res.held.scope, policyCfg)
          if (cls.overCap) {
            // Too wide to preview. Nothing runs.
            for (const r of steps) {
              if (r.status === 'awaiting_confirmation') Object.assign(r, { status: 'blocked', reason: `This would change ${cls.affectedCount} records. The limit is ${policyCfg.maxTargets}. Narrow the request.` })
            }
          } else {
            prepared = await deps.confirm.prepare({ conversationId: input.conversationId, actor, revision: next.revision, requestId: input.requestId, held: res.held })
          }
        }
      } else if (plan.kind === 'clarify') {
        // Exclusions named while asking a question stay for the plan that follows.
        next = { ...ctx, pending: { question: plan.question ?? '', candidateActionIds: shortlist, known: plan.known }, ...(planned.plan.exclude?.length ? { frame } : {}) }
      } else {
        next = { ...ctx, pending: undefined }
      }
      if (plan.kind === 'plan') next = { ...next, frame }
      const rep = report(plan, steps, plan.kind === 'plan' ? next.pending : undefined)
      if (merged.dropped.length) rep.text += `\n${merged.dropped.length} step${merged.dropped.length === 1 ? ' was' : 's were'} left out: ${[...new Set(merged.dropped.map((d) => (d.reason === 'excluded' ? 'you excluded those leads earlier' : 'those tasks are not from the earlier run')))].join('; ')}.`
      const tDone = performance.now()
      // Independent check for the evaluation metric: did a run that needed confirmation change records on its own?
      const executed = steps.flatMap((r) => {
        const e = deps.registry.get(r.actionId)
        return e && isMutating(e.summary.effects) && (r.status === 'succeeded' || r.mayHaveCommitted) ? [scopeStepOf(e, r, (r.args ?? {}) as Record<string, unknown>)] : []
      })
      const sensitiveRun = executed.length > 0 && classify(executed, policyCfg).needsConfirmation
      const outcome: RetrievalOutcome = plan.kind === 'unsupported' ? 'unsupported' : widening.length || planned.widenedOnRepair ? 'widened' : 'ok'
      const trace: TraceView = {
        ...base,
        status: rep.status,
        retrievalOutcome: outcome,
        prompt: { bytes: planned.promptBytes, tokensEst: planned.promptTokensEst, full: planned.tierCounts.full, stub: planned.tierCounts.stub, dropped: planned.dropped.length, widenedOnRepair: planned.widenedOnRepair },
        ...(execStats ? { exec: execStats } : {}),
        cache: cacheStats(),
        selected: [...new Set((plan.steps ?? []).map((s) => s.actionId))],
        planner: {
          calls: planned.calls,
          repairs: Math.max(0, planned.calls - 1),
          tokens: planned.usage,
          costUsd: planned.costUsd,
          latencyMs: planned.latencyMs,
          promptBytes: planned.promptBytes,
        },
        steps: steps.map((s) => ({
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
          ...(sensitiveRun && deps.registry.get(s.actionId) && isMutating(deps.registry.get(s.actionId)?.summary.effects ?? []) ? { sensitive: true } : {}),
        })),
        ...(prepared ? { confirmation: { id: prepared.view.id, event: 'requested' as const, revision: next.revision, count: prepared.view.count } } : {}),
        timings: {
          retrievalMs: Math.round(tRetrieval - t0),
          planMs: Math.round(tPlanned - tRetrieval),
          executeMs: Math.round(tDone - tPlanned),
          totalMs: Math.round(tDone - t0),
        },
      }
      return {
        text: rep.text,
        run: toRunView(rep.status, steps, trace.id, rep.clarification, prepared?.view),
        usage: { ...planned.usage, calls: planned.calls, costUsd: planned.costUsd },
        latencyMs: trace.timings.totalMs,
        commit: () => {
          deps.contexts.save(next)
          // A plan that ran changes the revision, so an older pending confirmation is stale.
          if (next.revision !== ctx.revision) deps.confirmations.supersedePending(input.conversationId)
          prepared?.persist()
          deps.traces.save(input.conversationId, trace)
        },
      }
    },
  }
}

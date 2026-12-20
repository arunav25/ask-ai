import { performance } from 'node:perf_hooks'
import type { Logger } from 'pino'
import { AppError } from '../errors.js'
import { isValidGrant } from '../agent/confirmGrant.js'
import { type PermissionHook, allowAll } from './permissions.js'
import type { Registry } from './registry.js'
import { ActionError, type Effect, type ExecutionContext } from './types.js'
import { isMutating } from './ids.js'
import type { FaultPlan } from '../agent/recovery/faults.js'

export type DispatchErrorCode = 'unknown_action' | 'input_invalid' | 'permission_denied' | 'handler_error' | 'output_invalid' | 'confirmation_required' | 'handler_timeout'
export interface FieldIssue {
  path: string
  code: string
  message: string
}
export interface DispatchFailure {
  code: DispatchErrorCode
  message: string
  actionId: string
  issues?: FieldIssue[]
  reason?: string
  mayHaveCommitted?: boolean
}
export interface DispatchMeta {
  actionId: string
  requestId: string
  effects: readonly Effect[]
  startedAt: string
  durationMs: number
}
export type DispatchResult<O = unknown> = { ok: true; output: O; meta: DispatchMeta } | { ok: false; error: DispatchFailure; meta: DispatchMeta }

export interface Dispatcher {
  dispatch(actionId: string, rawInput: unknown, ctx: ExecutionContext): Promise<DispatchResult>
}
export interface DispatcherDeps {
  registry: Registry
  permissions?: PermissionHook
  log: Pick<Logger, 'info' | 'warn' | 'error'>
  timer?: () => number
  /** Refuse destructive and external actions that carry no confirmation grant. The app turns this on. */
  requireConfirmation?: boolean
  /** Test-only fault injection. Never set in production: `buildApp` refuses it there. */
  faults?: FaultPlan
}

const MESSAGES: Record<DispatchErrorCode, string> = {
  unknown_action: 'Unknown action.',
  input_invalid: 'The action input is not valid.',
  permission_denied: 'You are not allowed to run this action.',
  handler_error: 'The action failed.',
  output_invalid: 'The action returned an unexpected result.',
  confirmation_required: 'This action needs the user to confirm it first.',
  handler_timeout: 'The action took too long and was stopped waiting.',
}

function issuesOf(error: { issues: ReadonlyArray<{ path: PropertyKey[]; code: string; message: string }> }): FieldIssue[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join('.'), code: i.code, message: i.message }))
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k])
  }
  return v
}

export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  const { registry, log } = deps
  const permissions = deps.permissions ?? allowAll
  const timer = deps.timer ?? (() => performance.now())

  return {
    async dispatch(actionId, rawInput, ctx) {
      const t0 = timer()
      const startedAt = ctx.clock.now().toISOString()
      const entry = registry.get(actionId)
      const effects = entry?.summary.effects ?? []
      const finish = (outcome: string, extra: Record<string, unknown> = {}): DispatchMeta => {
        const meta: DispatchMeta = { actionId, requestId: ctx.requestId, effects, startedAt, durationMs: timer() - t0 }
        const line = { actionId, requestId: ctx.requestId, moduleId: entry?.summary.moduleId, effects, outcome, durationMs: meta.durationMs, ...extra }
        if (outcome === 'ok') log.info(line, 'action dispatched')
        else log.warn(line, 'action failed')
        return meta
      }
      const fail = (f: Omit<DispatchFailure, 'actionId' | 'message'> & { message?: string }, logExtra?: Record<string, unknown>): DispatchResult => ({
        ok: false,
        error: { actionId, message: MESSAGES[f.code], ...f },
        meta: finish(f.code, logExtra),
      })

      if (!entry) return fail({ code: 'unknown_action' })
      const { action } = entry

      const parsed = action.input.safeParse(rawInput)
      if (!parsed.success) return fail({ code: 'input_invalid', issues: issuesOf(parsed.error) })
      const input = deepFreeze(parsed.data)

      try {
        const decision = await permissions({ actor: ctx.actor, workspace: ctx.workspace, requestId: ctx.requestId, action: entry.summary, effects, input })
        if (!decision.allow) return fail({ code: 'permission_denied' }, { denyReason: decision.reason })
      } catch (e) {
        // Fail closed.
        return fail({ code: 'permission_denied' }, { denyReason: 'permission hook threw', err: e instanceof Error ? e.message : String(e) })
      }

      const mutating = isMutating(effects)
      if (deps.requireConfirmation && (effects.includes('destructive') || effects.includes('external')) && !isValidGrant(ctx.confirmation, actionId)) {
        return fail({ code: 'confirmation_required' })
      }
      let result: unknown
      try {
        const fx = deps.faults?.match(actionId, input)
        if (fx?.kind === 'fail_transient') return fail({ code: 'handler_error', message: 'Injected transient failure.', mayHaveCommitted: false })
        if (fx?.kind === 'fail_definite') return fail({ code: 'handler_error', message: 'Injected failure.', reason: fx.reason ?? 'invalid_state' })
        if (fx?.kind === 'timeout') await new Promise<never>(() => undefined)
        if (fx?.kind === 'before') fx.run(ctx, input)
        result = await action.execute(input, ctx)
        if (fx?.kind === 'commit_then_fail') return fail({ code: 'handler_error', message: 'Injected failure after commit.', mayHaveCommitted: true })
      } catch (e) {
        if (e instanceof ActionError) {
          return fail({ code: 'handler_error', message: e.message, reason: e.reason, mayHaveCommitted: mutating || undefined })
        }
        log.error({ actionId, requestId: ctx.requestId, err: e }, 'action handler threw')
        return fail({ code: 'handler_error', mayHaveCommitted: mutating || undefined })
      }

      const out = action.output.safeParse(result)
      if (!out.success) return fail({ code: 'output_invalid', issues: issuesOf(out.error), mayHaveCommitted: mutating || undefined })
      return { ok: true, output: out.data, meta: finish('ok') }
    },
  }
}

export function failureToAppError(f: DispatchFailure): AppError {
  const status = { unknown_action: 404, input_invalid: 400, permission_denied: 403, handler_error: f.reason ? 422 : 500, output_invalid: 500, confirmation_required: 409, handler_timeout: 504 }[f.code]
  const details: Record<string, unknown> = { actionId: f.actionId }
  if (f.issues) details.issues = f.issues
  if (f.reason) details.reason = f.reason
  if (f.code === 'output_invalid') details.mayHaveCommitted = f.mayHaveCommitted ?? false
  return new AppError(f.code, f.message, status, details)
}

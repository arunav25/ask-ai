import { LEAD_REASONS, type LeadReason, REASON_TEXT } from '../domain/policy.js'
import { actionFor } from './recovery/classify.js'
import type { ConfirmationView, FailureGroup, Plan, RunStatus, RunStepView, RunView, StepRecord } from './types.js'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function label(output: unknown): string {
  if (!isObj(output)) return ''
  const name = typeof output.name === 'string' ? output.name : [output.firstName, output.lastName].filter((x) => typeof x === 'string').join(' ')
  const bits = [typeof output.id === 'string' ? `id ${output.id}` : '', typeof output.email === 'string' ? output.email : '', typeof output.ownerId === 'string' ? `owner ${output.ownerId}` : ''].filter(Boolean)
  return [name, bits.length ? `(${bits.join(', ')})` : ''].filter(Boolean).join(' ')
}

function describe(s: StepRecord): string {
  switch (s.status) {
    case 'succeeded': {
      const out = s.output
      const l = label(out)
      if (s.outcome === 'found' && isObj(out) && Array.isArray(out.items)) {
        const total = typeof out.total === 'number' ? out.total : out.items.length
        const names = out.items.slice(0, 3).map(label).filter(Boolean).join('; ')
        return `${s.name}: found ${total} result${total === 1 ? '' : 's'}${names ? ` (${names})` : ''}.`
      }
      if (s.outcome === 'found') return `${s.name}: ${l || 'done'}.`
      const verified = s.verified === 'yes' ? 'Verified by a separate read.' : 'Not independently verified.'
      if (s.outcome === 'already_existed') return `${s.name}: it already existed, so nothing new was created${l ? `: ${l}` : ''}. ${verified}`
      if (s.outcome === 'replayed') return `${s.name}: already done, nothing changed${l ? `: ${l}` : ''}. ${verified}`
      return `${s.name}: done${l ? `: ${l}` : ''}. ${verified}`
    }
    case 'failed': {
      const tries = s.attempts && s.attempts > 1 ? ` (${s.attempts} attempts)` : ''
      const unconfirmed = s.unconfirmed ? ' Unconfirmed: it is not known whether the change was saved.' : ''
      return `${s.name}: failed${tries}. ${s.reason ?? 'No reason was given.'}${unconfirmed}`
    }
    case 'skipped':
      return `${s.name}: skipped. ${s.reason ?? ''}`.trim()
    case 'blocked':
      return `${s.name}: not run. ${s.reason ?? ''}`.trim()
    case 'needs_input':
      return `${s.name}: waiting for you. ${s.reason ?? ''}`.trim()
    case 'awaiting_confirmation':
      return `${s.name}: waiting for your approval. Not run yet.`
    case 'declined':
      return `${s.name}: declined. Nothing was changed.`
    case 'cancelled':
      return `${s.name}: not run. The run was stopped before this step.`
  }
}

export function countsOf(steps: readonly StepRecord[]): RunView['counts'] {
  const c = { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0, cancelled: 0, unconfirmed: 0, retryable: 0 }
  for (const s of steps) {
    if (s.status === 'needs_input') c.pending++
    else if (s.status === 'awaiting_confirmation') c.awaiting++
    else c[s.status]++
    if (s.unconfirmed) c.unconfirmed++
    if ((s.status === 'failed' || s.status === 'cancelled') && s.retryable) c.retryable++
  }
  return c
}

/** Failed steps grouped by reason and class. Built from step records, never from model text. */
export function failuresOf(steps: readonly { id: string; status: string; reason?: string; errorClass?: StepRecord['errorClass']; retryable?: boolean }[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>()
  for (const s of steps) {
    if (s.status !== 'failed') continue
    const cls = s.errorClass ?? 'definite'
    const reason = s.reason ?? 'No reason was given.'
    const k = `${cls}|${reason}`
    const g = groups.get(k) ?? { reason, class: cls, count: 0, stepIds: [], retryable: !!s.retryable, action: actionFor(cls) }
    g.count++
    if (g.stepIds.length < 10) g.stepIds.push(s.id)
    groups.set(k, g)
  }
  return [...groups.values()]
}

export function statusOf(steps: readonly StepRecord[]): RunStatus {
  const c = countsOf(steps)
  if (c.succeeded === steps.length) return 'completed'
  if (c.awaiting > 0) return 'awaiting_confirmation'
  if (c.declined > 0 && c.succeeded === 0 && c.failed === 0) return 'declined'
  return c.succeeded > 0 ? 'partial' : 'failed'
}

const EMPTY_REASON: Record<string, LeadReason> = { team_archived: 'no_eligible_rep', no_active_members: 'no_eligible_rep', all_unavailable: 'no_eligible_rep', all_overloaded: 'rep_overloaded' }

/**
 * Lead follow-up sections built from step outputs, not from model text: who was left out and why,
 * and which eligible leads got no owner because no rep could take them. Empty for other plans.
 */
export function followUpLines(steps: readonly StepRecord[]): string[] {
  const search = steps.find((s) => s.actionId === 'M03.A03' && s.status === 'succeeded' && isObj(s.output) && Array.isArray(s.output.excluded))
  if (!search || !isObj(search.output)) return []
  const items = (Array.isArray(search.output.items) ? search.output.items : []).filter(isObj)
  const lines: string[] = []
  const excluded = (search.output.excluded as Array<{ leadId: string; reason: string }>) ?? []
  for (const reason of LEAD_REASONS) {
    const ids = excluded.filter((e) => e.reason === reason).map((e) => e.leadId)
    if (ids.length) lines.push(`Left out (${ids.length}): ${REASON_TEXT[reason]} ${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', ...' : ''}`)
  }
  const never = items.filter((i) => i.outreach === 'never').length
  if (never) lines.push(`${never} of ${items.length} eligible leads were never contacted. They are included.`)
  const reps = steps.find((s) => s.actionId === 'M49.A09' && s.status === 'succeeded')
  if (reps && isObj(reps.output)) {
    const targeted = new Set(steps.flatMap((s) => (s.actionId === 'M03.A05' || s.actionId === 'M06.A01') && isObj(s.args) && typeof s.args.leadId === 'string' ? [s.args.leadId] : []))
    const reason = typeof reps.output.emptyReason === 'string' ? EMPTY_REASON[reps.output.emptyReason] : undefined
    const left = items.map((i) => String(i.id)).filter((id) => !targeted.has(id))
    if (left.length) lines.push(`Unassigned and pending (${left.length}): ${REASON_TEXT[reason ?? 'rep_overloaded']} ${left.slice(0, 5).join(', ')}${left.length > 5 ? ', ...' : ''}`)
  }
  return lines
}

export interface Report {
  text: string
  status: RunStatus
  clarification?: RunView['clarification']
}

/** Builds the reply from verified step records. No model call. Counts equal the records. */
export function report(plan: Plan, steps: readonly StepRecord[], pending?: { question: string; options?: Array<{ id: string; label: string }> }): Report {
  if (plan.kind === 'clarify') return { text: plan.question ?? 'What should I use?', status: 'clarify', clarification: { question: plan.question ?? '' } }
  if (plan.kind === 'answer') return { text: plan.text ?? '', status: 'answered' }
  if (plan.kind === 'unsupported') return { text: plan.text?.trim() || 'I cannot do that with the actions I have. Nothing was changed.', status: 'unsupported' }
  const status = statusOf(steps)
  const c = countsOf(steps)
  const cancelled = c.cancelled ? ` ${c.cancelled} not run because the run was stopped.` : ''
  const hint = c.retryable ? ` ${c.retryable} can be retried safely.` : ''
  const head =
    status === 'completed'
      ? `Done. ${c.succeeded} of ${steps.length} step${steps.length === 1 ? '' : 's'} completed.`
      : status === 'awaiting_confirmation'
        ? `Nothing was changed yet. ${c.awaiting} step${c.awaiting === 1 ? '' : 's'} need${c.awaiting === 1 ? 's' : ''} your approval.`
        : status === 'declined'
          ? 'Nothing was changed.'
        : status === 'partial'
            ? `Partly done. ${c.succeeded} of ${steps.length} steps completed${c.failed ? `, ${c.failed} failed` : ''}${c.skipped ? `, ${c.skipped} skipped` : ''}.${cancelled}${hint}`
            : `I could not complete this. No change was confirmed.${cancelled}${hint}`
  const lines = steps.map((s) => `- ${describe(s)}`)
  const clarification = pending ? { question: pending.question, options: pending.options } : undefined
  return { text: [head, ...lines, ...followUpLines(steps).map((l) => `- ${l}`)].join('\n'), status, clarification }
}

/** The public view of one step record. Never exposes args or output. */
export const toStepView = (s: StepRecord): RunStepView => ({ id: s.id, actionId: s.actionId, name: s.name, status: s.status, outcome: s.outcome, verified: s.verified, reason: s.reason, summary: s.summary, ...(s.targets?.length ? { targets: s.targets } : {}), ...(s.errorClass ? { errorClass: s.errorClass } : {}), ...(s.attempts ? { attempts: s.attempts } : {}), ...(s.unconfirmed ? { unconfirmed: true } : {}), ...(s.retryable ? { retryable: true } : {}) })

export function toRunView(status: RunStatus, steps: readonly StepRecord[], traceId: string, clarification?: RunView['clarification'], confirmation?: ConfirmationView): RunView {
  return {
    status,
    ...(clarification ? { clarification } : {}),
    ...(confirmation ? { confirmation } : {}),
    steps: steps.map(toStepView),
    counts: countsOf(steps),
    ...(steps.some((s) => s.status === 'failed') ? { failures: failuresOf(steps) } : {}),
    traceId,
  }
}

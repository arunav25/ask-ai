import { createHash } from 'node:crypto'
import type { ConfirmationRow } from './confirmations.js'
import type { SkipRules } from '../domain/reminders.js'
import { REMINDERS_EXPANDS_TO } from './derivedReminders.js'
import { FAN_OUT_ID, REMINDERS_ID, type Plan, type PlanStep, type StepRecord } from './types.js'

/**
 * What the conversation knows about a follow-up job: the audience, user exclusions, the due date and, after
 * execution, the tasks the run created. Kept in the conversation context and merged by code, never by the model.
 */
export interface PlanFrame {
  audience: { createdFrom?: string; createdTo?: string; campaignId?: string; source?: string; quietDays?: number }
  /** Lead ids the user asked to skip. Append-only. */
  exclusions: string[]
  dueDate?: string
  run?: { tasks: Array<{ taskId: string; leadId: string }> }
  /** J6: the skip rules of the reminders run and the reminder drafts it created. Ids only. */
  reminders?: ReminderRun
  /** Actions of the last plan. A follow-up keeps them on the shortlist. */
  actions?: string[]
}
export interface ReminderRun {
  /** Append-only: a rule that was on stays on. */
  skip: SkipRules
  drafts: Array<{ invoiceId: string; emailId: string; active: boolean }>
}
export const MAX_RUN_DRAFTS = 50
export const emptyFrame = (): PlanFrame => ({ audience: {}, exclusions: [] })

export const MAX_EXCLUSIONS = 50
export const MAX_RUN_TASKS = 50

/** refine_pending: a confirmation waits. followup_run: a run finished and left tasks. new: neither. */
export type FollowUpMode = 'new' | 'refine_pending' | 'followup_run'
export function followUpMode(frame: PlanFrame | undefined, pending: Pick<ConfirmationRow, 'id'> | undefined): FollowUpMode {
  if (pending) return 'refine_pending'
  return frame?.run?.tasks.length ? 'followup_run' : 'new'
}

/**
 * A turn is a follow-up on the earlier run only when its task steps name tasks from that run. Any other request in
 * the conversation, such as a task change for an unrelated task, stays a new request.
 */
export function refersToRun(frame: PlanFrame | undefined, plan: Pick<Plan, 'steps'>): boolean {
  const runTasks = new Set((frame?.run?.tasks ?? []).map((t) => t.taskId))
  return (plan.steps ?? []).some((s) => TASK_ARG_ACTIONS.test(s.actionId) && runTasks.has(lit(s.args.taskId) ?? ''))
}

const LEAD_ARG_ACTIONS = new Set(['M03.A05', 'M06.A01'])
const TASK_ARG_ACTIONS = /^M06\.A0[4-9]$|^M06\.A10$/
const lit = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** A task key per conversation and lead. Repeating a request, or changing only the due date, finds the same task. */
export const taskKey = (conversationId: string, leadId: string): string => `fu-${createHash('sha256').update(`${conversationId}|${leadId}`).digest('hex').slice(0, 24)}`

/** True when a step undoes earlier work: it cancels a task or clears an owner. Such steps always wait for approval. */
export function isReversal(step: Pick<PlanStep, 'actionId' | 'args'>): boolean {
  if (step.actionId === 'M06.A10') return true
  return (step.actionId === 'M03.A05' || step.actionId === 'M06.A05') && step.args.ownerId === null
}

/**
 * A check on resolved args, run just before a write. It covers ids that came from $ref wiring, which mergeFrame cannot see.
 * Returns a reason when the step must not run.
 */
export type ScopeGuard = (actionId: string, args: Record<string, unknown>) => string | undefined

/** Builds the guard: excluded leads never change, and (when `runOnly`) only tasks of the earlier run may change. */
export function scopeGuard(frame: PlanFrame | undefined, opts: { runOnly: boolean }): ScopeGuard | undefined {
  const excluded = new Set(frame?.exclusions ?? [])
  const runTasks = new Set((frame?.run?.tasks ?? []).map((t) => t.taskId))
  if (excluded.size === 0 && !opts.runOnly) return undefined
  return (actionId, args) => {
    const leadId = lit(args.leadId)
    if (LEAD_ARG_ACTIONS.has(actionId) && leadId !== undefined && excluded.has(leadId)) return 'You excluded this lead earlier, so it was left unchanged.'
    const taskId = lit(args.taskId)
    if (opts.runOnly && TASK_ARG_ACTIONS.test(actionId) && taskId !== undefined && !runTasks.has(taskId)) return 'This task is not from the earlier run, so it was left unchanged.'
    return undefined
  }
}

export interface MergeResult {
  plan: Plan
  frame: PlanFrame
  /** Steps removed because they were out of scope, with the reason. */
  dropped: Array<{ stepId: string; reason: 'excluded' | 'not_from_run' }>
}

/**
 * Applies the stored frame to a plan: user exclusions cannot be dropped by a rewrite, task keys are fixed per lead,
 * and in follow-up mode only the earlier run's tasks may change.
 */
export function mergeFrame(prev: PlanFrame | undefined, plan: Plan, conversationId: string, requested: FollowUpMode): MergeResult {
  const mode: FollowUpMode = requested === 'followup_run' && !refersToRun(prev, plan) ? 'new' : requested
  const frame: PlanFrame = { ...emptyFrame(), ...prev, audience: { ...(prev?.audience ?? {}) }, exclusions: [...(prev?.exclusions ?? [])] }
  for (const id of plan.exclude ?? []) if (!frame.exclusions.includes(id) && frame.exclusions.length < MAX_EXCLUSIONS) frame.exclusions.push(id)
  if (plan.kind !== 'plan') return { plan, frame, dropped: [] }

  const excluded = new Set(frame.exclusions)
  const runTasks = new Set((prev?.run?.tasks ?? []).map((t) => t.taskId))
  const dropped: MergeResult['dropped'] = []
  const gone = new Set<string>()
  for (const s of plan.steps ?? []) {
    const leadId = lit(s.args.leadId)
    if (LEAD_ARG_ACTIONS.has(s.actionId) && leadId !== undefined && excluded.has(leadId)) {
      dropped.push({ stepId: s.id, reason: 'excluded' })
      gone.add(s.id)
    } else if (mode === 'followup_run' && TASK_ARG_ACTIONS.test(s.actionId) && lit(s.args.taskId) !== undefined && !runTasks.has(lit(s.args.taskId) as string)) {
      dropped.push({ stepId: s.id, reason: 'not_from_run' })
      gone.add(s.id)
    }
  }
  const steps = (plan.steps ?? [])
    .filter((s) => !gone.has(s.id))
    .map((s) => {
      const leadId = lit(s.args.leadId)
      const keyed = s.actionId === 'M06.A01' && leadId !== undefined && s.args.idempotencyKey === undefined ? { ...s.args, idempotencyKey: taskKey(conversationId, leadId) } : s.args
      return { ...s, args: keyed, dependsOn: s.dependsOn.filter((d) => !gone.has(d)) }
    })

  // What this plan says about the audience and due date becomes the new frame.
  for (const s of steps) {
    if (s.actionId === 'M03.A03') {
      const a = s.args
      const pick = (k: keyof PlanFrame['audience']) => (a[k] !== undefined ? { [k]: a[k] } : {})
      frame.audience = { ...frame.audience, ...pick('createdFrom'), ...pick('createdTo'), ...pick('campaignId'), ...pick('source'), ...pick('quietDays') } as PlanFrame['audience']
    }
    if ((s.actionId === 'M06.A01' || s.actionId === 'M06.A06') && lit(s.args.dueDate) !== undefined) frame.dueDate = lit(s.args.dueDate)
    const due = s.actionId === FAN_OUT_ID && typeof s.args.task === 'object' && s.args.task !== null ? lit((s.args.task as Record<string, unknown>).dueDate) : undefined
    if (due !== undefined) frame.dueDate = due
  }
  // The fan-out is not a catalog action: a follow-up needs the actions it expands into, and the action that withdraws what a step created.
  // An earlier reminder run keeps its actions on the shortlist, so a later turn can still narrow it after an unrelated turn.
  frame.actions = [...new Set([...steps.flatMap((x) => (x.actionId === FAN_OUT_ID ? ['M03.A05', 'M06.A01'] : x.actionId === REMINDERS_ID ? [...REMINDERS_EXPANDS_TO] : [x.actionId])), ...(frame.reminders ? REMINDERS_EXPANDS_TO : [])])].slice(0, 12)
  return { plan: { ...plan, steps }, frame, dropped }
}

/** Records the tasks a run created, added to those of earlier runs. A run that creates nothing keeps the record. */
export function recordRun(frame: PlanFrame, steps: readonly StepRecord[]): PlanFrame {
  const created = steps.flatMap((r) => {
    const o = r.output as { id?: unknown; leadId?: unknown } | undefined
    return r.actionId === 'M06.A01' && r.status === 'succeeded' && typeof o?.id === 'string' && typeof o.leadId === 'string' ? [{ taskId: o.id, leadId: o.leadId }] : []
  })
  if (created.length === 0) return recordReminders(frame, steps)
  const seen = new Set<string>()
  // Earlier runs stay known, so a second batch does not make the first one's tasks unreachable.
  const tasks = [...(frame.run?.tasks ?? []), ...created].filter((t) => !seen.has(t.taskId) && seen.add(t.taskId)).slice(-MAX_RUN_TASKS)
  return recordReminders({ ...frame, run: { tasks } }, steps)
}

/**
 * Records a reminders run: the skip rules in force and the drafts it made or withdrew. A rule whose withdrawals still wait
 * for approval is not recorded yet, so declining the confirmation leaves the earlier rules in place.
 */
export function recordReminders(frame: PlanFrame, steps: readonly StepRecord[]): PlanFrame {
  const run = steps.find((r) => r.actionId === REMINDERS_ID && r.status === 'succeeded')
  if (!run) return frame
  const kids = steps.filter((r) => r.parent === run.id)
  if (kids.some((r) => r.status === 'awaiting_confirmation')) return frame
  const out = run.output as { skip?: SkipRules } | undefined
  const prev = frame.reminders
  const skip: SkipRules = { remindedThisWeek: !!(prev?.skip.remindedThisWeek || out?.skip?.remindedThisWeek), openTicket: !!(prev?.skip.openTicket || out?.skip?.openTicket) }
  const drafts = [...(prev?.drafts ?? [])]
  for (const r of kids) {
    const o = r.output as { id?: unknown; invoiceId?: unknown } | undefined
    if (r.status !== 'succeeded' || typeof o?.id !== 'string') continue
    if (r.actionId === 'M13.A01' && typeof o.invoiceId === 'string' && !drafts.some((d) => d.emailId === o.id)) drafts.push({ invoiceId: o.invoiceId, emailId: o.id, active: true })
    if (r.actionId === 'M13.A05') for (const d of drafts) if (d.emailId === o.id) d.active = false
  }
  return { ...frame, reminders: { skip, drafts: drafts.slice(-MAX_RUN_DRAFTS) } }
}

/** Compact planner text. Counts, not ids. */
export function renderFrame(f: PlanFrame | undefined, mode: FollowUpMode): string {
  const lines = [`mode: ${mode}`]
  if (!f) return lines.join('\n')
  const a = Object.entries(f.audience).map(([k, v]) => `${k}=${v}`)
  const bits = [a.length ? `audience ${a.join(' ')}` : '', f.dueDate ? `due=${f.dueDate}` : '', `user exclusions=${f.exclusions.length}`, f.run ? `earlier run: ${f.run.tasks.length} tasks created` : '', f.reminders ? `earlier reminder run: ${f.reminders.drafts.filter((d) => d.active).length} drafts, skip rules: ${Object.entries(f.reminders.skip).filter(([, on]) => on).map(([k]) => k).join(', ') || 'none'}` : ''].filter(Boolean)
  lines.push(`frame: ${bits.join('; ')}`)
  return lines.join('\n')
}

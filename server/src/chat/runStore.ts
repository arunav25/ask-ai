import { maskPii } from '../agent/trace.js'
import type { ConfirmationView, RunStepView, RunView } from '../agent/types.js'

/** The public part of a run that is stored with an assistant message. No token, args, output or trace internals. */
export interface StoredRun {
  v: 1
  status: RunView['status']
  steps: RunStepView[]
  counts: RunView['counts']
  failures?: RunView['failures']
  confirmationId?: string
  clarification?: RunView['clarification']
  confirmation?: Omit<ConfirmationView, 'token'>
}

/** Room for a 25 lead fan-out: the fan-out step, an assignment and a task per lead, and the reads. */
const MAX_STEPS = 60
const MAX_TARGETS = 25
const MAX_STR = 200

const clip = (s: string): string => (s.length > MAX_STR ? `${s.slice(0, MAX_STR - 1)}…` : s)

function stepOf(s: RunStepView): RunStepView {
  const summary = s.summary
    ? Object.fromEntries(Object.entries(s.summary).map(([k, v]) => [k, typeof v === 'string' ? clip(maskPii(v) as string) : v]))
    : undefined
  return {
    id: s.id,
    actionId: s.actionId,
    name: s.name,
    status: s.status,
    ...(s.outcome ? { outcome: s.outcome } : {}),
    verified: s.verified,
    ...(s.reason === undefined ? {} : { reason: clip(maskPii(s.reason) as string) }),
    ...(summary ? { summary } : {}),
    ...(s.targets?.length ? { targets: s.targets.slice(0, MAX_TARGETS) } : {}),
    ...(s.errorClass ? { errorClass: s.errorClass } : {}),
    ...(s.attempts ? { attempts: s.attempts } : {}),
    ...(s.unconfirmed ? { unconfirmed: true } : {}),
    ...(s.retryable ? { retryable: true } : {}),
    ...(s.parent ? { parent: s.parent } : {}),
  }
}

/** The only function that builds what is written to `messages.run_json` and sent in events. */
export function toStoredRun(run: RunView): StoredRun {
  const c = run.confirmation
  return {
    v: 1,
    status: run.status,
    steps: run.steps.slice(0, MAX_STEPS).map(stepOf),
    counts: run.counts,
    ...(run.confirmationId ? { confirmationId: run.confirmationId } : {}),
    ...(run.failures ? { failures: run.failures.slice(0, 10).map((f) => ({ ...f, reason: clip(maskPii(f.reason) as string) })) } : {}),
    ...(run.clarification ? { clarification: { question: clip(run.clarification.question), ...(run.clarification.options ? { options: run.clarification.options.slice(0, 10) } : {}) } } : {}),
    ...(c
      ? {
          confirmation: {
            id: c.id,
            status: c.status,
            operation: clip(c.operation),
            reasons: c.reasons,
            count: c.count,
            examples: c.examples.slice(0, 5).map((e) => ({ id: e.id, label: clip(e.label) })),
            ...(c.assignments ? { assignments: c.assignments.slice(0, 25).map((a) => ({ leadId: clip(a.leadId), ownerId: clip(a.ownerId) })) } : {}),
            unknownScope: c.unknownScope,
            expiresAt: c.expiresAt,
          },
        }
      : {}),
  }
}

/** Null for rows written before runs were stored, and for bad JSON. */
export function parseStoredRun(json: string | null | undefined): StoredRun | null {
  if (!json) return null
  try {
    const v = JSON.parse(json) as StoredRun
    return v && v.v === 1 && Array.isArray(v.steps) ? v : null
  } catch {
    return null
  }
}

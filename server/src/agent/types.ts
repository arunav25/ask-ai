import { z } from 'zod'
import type { PlanFrame } from './planFrame.js'
import type { FailureClass } from './recovery/classify.js'

/** Id of the derived fan-out step (J4). It is not a catalog action: code expands it. */
export const FAN_OUT_ID = 'D01'
/** Id of the derived reminders step (J6). Code applies the history and ticket rules and expands it into reads and drafts. */
export const REMINDERS_ID = 'D02'

export type PlanKind = 'plan' | 'clarify' | 'answer' | 'unsupported'

/** A reference to an earlier step output: "s1.id" or "s1.items[].id". "[]" selects exactly one element. */
export interface Ref {
  $ref: string
}
export interface PlanStep {
  id: string
  actionId: string
  args: Record<string, unknown>
  dependsOn: string[]
  /** Internal, set by code only (`planSchema` rejects it). The step belongs to the fan-out of this lead. */
  group?: string
  /** Internal, set by code only. Records the step changes, when its args do not name them. */
  scopeTarget?: string[]
}
export interface Plan {
  kind: PlanKind
  steps?: PlanStep[]
  question?: string
  text?: string
  /** Facts to keep when asking a question, so they are not asked again. */
  known?: Record<string, string | number | boolean>
  /** Lead ids the user asked to skip. Kept across follow-ups. */
  exclude?: string[]
}

const stepSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,23}$/),
    actionId: z.string().max(40),
    args: z.record(z.string(), z.unknown()).default({}),
    dependsOn: z.array(z.string()).default([]),
  })
  .strict()

export const planSchema = z
  .object({
    kind: z.enum(['plan', 'clarify', 'answer', 'unsupported']),
    steps: z.array(stepSchema).max(40).optional(),
    question: z.string().max(500).optional(),
    text: z.string().max(2000).optional(),
    known: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
    exclude: z.array(z.string().max(64)).max(50).optional(),
  })
  .strict()

/** Flat, provider-safe JSON schema for structured output. The Zod schema is the real check. */
export const planJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['plan', 'clarify', 'answer', 'unsupported'] },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          actionId: { type: 'string' },
          args: { type: 'object' },
          dependsOn: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'actionId', 'args', 'dependsOn'],
      },
    },
    question: { type: 'string' },
    text: { type: 'string' },
    known: { type: 'object' },
    exclude: { type: 'array', items: { type: 'string' } },
  },
  required: ['kind'],
}

export type StepStatus = 'succeeded' | 'failed' | 'skipped' | 'blocked' | 'needs_input' | 'awaiting_confirmation' | 'declined' | 'cancelled'
export type Verified = 'yes' | 'no' | 'not_available'
export type Outcome = 'written' | 'found' | 'already_existed' | 'replayed'

export interface StepRecord {
  id: string
  actionId: string
  name: string
  status: StepStatus
  outcome?: Outcome
  verified: Verified
  reason?: string
  errorCode?: string
  mayHaveCommitted?: boolean
  /** Validated handler output. Internal only. */
  output?: unknown
  /** Resolved args as sent to the handler. Internal only; masked before storage. */
  args?: unknown
  /** Public and PII-light. */
  summary?: Record<string, string | number | boolean | null>
  options?: Array<{ id: string; label: string }>
  durationMs?: number
  /** Records this step changed, as "<module>:<id>". */
  targets?: string[]
  /** How the failure was classified. Only on failed steps. */
  errorClass?: FailureClass
  /** Handler attempts made for this step. Set when more than one was needed. */
  attempts?: number
  /** A write whose outcome could not be confirmed. Never retried blindly. */
  unconfirmed?: boolean
  /** The user may ask to run this failed step again. */
  retryable?: boolean
  /** The fan-out step that created this step. */
  parent?: string
}

export type RunStatus =
  | 'completed'
  | 'partial'
  | 'failed'
  | 'clarify'
  | 'answered'
  | 'unsupported'
  | 'retrieval_miss'
  | 'invalid_plan'
  | 'awaiting_confirmation'
  | 'declined'

export interface RunStepView {
  id: string
  actionId: string
  name: string
  status: StepStatus
  outcome?: Outcome
  verified: Verified
  reason?: string
  summary?: StepRecord['summary']
  targets?: string[]
  errorClass?: FailureClass
  attempts?: number
  unconfirmed?: boolean
  retryable?: boolean
  parent?: string
}
/** Failed steps with the same reason and class, for the report. */
export interface FailureGroup {
  reason: string
  class: FailureClass
  count: number
  /** First step ids of the group. */
  stepIds: string[]
  retryable: boolean
  /** What the user can do next. */
  action: string
}
export type ConfirmationStatus = 'pending' | 'approved' | 'declined' | 'superseded' | 'expired' | 'consumed'
export type GateReason = 'destructive' | 'external' | 'bulk' | 'unknown_scope'
export interface ConfirmationView {
  id: string
  /** Only on first issue and on restore. It rotates on every restore. */
  token?: string
  status: ConfirmationStatus
  /** For example "Cancel task: 6 records". Built from action names and counts, no model. */
  operation: string
  reasons: GateReason[]
  count: number
  examples: Array<{ id: string; label: string }>
  unknownScope: boolean
  /** J4: the lead to rep list computed in code. Approval executes exactly this list. */
  assignments?: Array<{ leadId: string; ownerId: string }>
  expiresAt: string
}
export interface RunView {
  status: RunStatus
  confirmation?: ConfirmationView
  clarification?: { question: string; options?: Array<{ id: string; label: string }> }
  steps: RunStepView[]
  counts: { succeeded: number; failed: number; skipped: number; blocked: number; pending: number; awaiting: number; declined: number; cancelled?: number; unconfirmed?: number; retryable?: number }
  failures?: FailureGroup[]
  /** The approved confirmation this run came from. Lets the UI offer a retry of failed steps. */
  confirmationId?: string
  traceId: string
}

export interface ConversationContext {
  conversationId: string
  /** Plan revision. Later tasks bind confirmations to it. */
  revision: number
  selected: Record<string, string>
  seenIds: string[]
  filters: Record<string, string>
  timeframe?: { from: string; to: string }
  lastOutputs: Record<string, { ids: string[]; count: number }>
  /** Follow-up job state: audience, user exclusions, due date and the tasks of the last run. */
  frame?: PlanFrame
  pending?: {
    question: string
    candidateActionIds: string[]
    known?: Plan['known']
    options?: Array<{ id: string; label: string }>
  }
}

export const emptyContext = (conversationId: string): ConversationContext => ({
  conversationId,
  revision: 0,
  selected: {},
  seenIds: [],
  filters: {},
  lastOutputs: {},
})

/** Progress of a running plan. Public data only. */
export type ExecEvent =
  | { type: 'step_started'; step: { id: string; actionId: string; name: string } }
  | { type: 'step_finished'; step: RunStepView }
export type TurnProgress = { type: 'phase'; phase: 'planning' | 'executing' } | ExecEvent

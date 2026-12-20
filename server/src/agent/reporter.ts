import type { Plan, RunStatus, RunView, StepRecord } from './types.js'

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
    case 'failed':
      return `${s.name}: failed. ${s.reason ?? 'No reason was given.'}`
    case 'skipped':
      return `${s.name}: skipped. ${s.reason ?? ''}`.trim()
    case 'blocked':
      return `${s.name}: not run. ${s.reason ?? ''}`.trim()
    case 'needs_input':
      return `${s.name}: waiting for you. ${s.reason ?? ''}`.trim()
  }
}

export function countsOf(steps: readonly StepRecord[]): RunView['counts'] {
  const c = { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0 }
  for (const s of steps) {
    if (s.status === 'needs_input') c.pending++
    else c[s.status]++
  }
  return c
}

export function statusOf(steps: readonly StepRecord[]): RunStatus {
  const c = countsOf(steps)
  if (c.succeeded === steps.length) return 'completed'
  if (c.blocked > 0 && c.succeeded === 0 && c.failed === 0 && c.pending === 0) return 'needs_confirmation'
  return c.succeeded > 0 ? 'partial' : 'failed'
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
  const head =
    status === 'completed'
      ? `Done. ${c.succeeded} of ${steps.length} step${steps.length === 1 ? '' : 's'} completed.`
      : status === 'needs_confirmation'
        ? 'Nothing was run. This needs a confirmation step that is not available yet.'
        : status === 'partial'
          ? `Partly done. ${c.succeeded} of ${steps.length} steps completed.`
          : 'I could not complete this. No change was confirmed.'
  const lines = steps.map((s) => `- ${describe(s)}`)
  const clarification = pending ? { question: pending.question, options: pending.options } : undefined
  return { text: [head, ...lines].join('\n'), status, clarification }
}

export function toRunView(status: RunStatus, steps: readonly StepRecord[], traceId: string, clarification?: RunView['clarification']): RunView {
  return {
    status,
    ...(clarification ? { clarification } : {}),
    steps: steps.map((s) => ({ id: s.id, actionId: s.actionId, name: s.name, status: s.status, outcome: s.outcome, verified: s.verified, reason: s.reason, summary: s.summary })),
    counts: countsOf(steps),
    traceId,
  }
}

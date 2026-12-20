import type { TraceView } from '../agent/trace.js'
import type { TurnTiming } from './types.js'

/**
 * First useful result per turn, from the agent trace. Spinners, phase events and generic acknowledgements never count.
 * - clarification, answer, unsupported reply and confirmation request: retrieval + planning.
 * - a plan with a step that finished: retrieval + planning + the shortest finished step of the first wave.
 * - nothing useful (retrieval miss, invalid plan, every step failed): null.
 */
export function firstUsefulMs(view: TraceView | undefined): number | null {
  if (!view) return null
  const lead = view.timings.retrievalMs + view.timings.planMs
  const done = view.steps.filter((s) => s.status === 'succeeded' && typeof s.durationMs === 'number')
  if (done.length) return lead + Math.min(...done.map((s) => s.durationMs!))
  const useful = new Set(['clarify', 'answered', 'unsupported', 'awaiting_confirmation'])
  return useful.has(view.status) ? lead : null
}

export function turnTiming(view: TraceView | undefined, wallMs: number, confirmWaitMs: number, timedOut: boolean): TurnTiming {
  return { firstUsefulMs: timedOut ? null : firstUsefulMs(view), completionMs: wallMs, confirmWaitMs, timedOut }
}

import type { DispatchFailure } from '../../registry/dispatcher.js'

/**
 * - definite: the call failed for sure and will fail again (validation, permission, confirmation, unsupported, expected domain errors). Never retried.
 * - conflict: the record changed since it was read. Never retried blindly.
 * - transient: a read, or a write that cannot have committed, failed for a reason that may pass.
 * - uncertain: a write failed or timed out and may have committed. It is retried only after a read shows it is absent.
 */
export type FailureClass = 'definite' | 'conflict' | 'transient' | 'uncertain'

const DEFINITE_CODES = new Set(['input_invalid', 'permission_denied', 'confirmation_required', 'unknown_action', 'output_invalid'])

export function classifyFailure(f: Pick<DispatchFailure, 'code' | 'reason' | 'mayHaveCommitted'>, mutating: boolean): FailureClass {
  if (DEFINITE_CODES.has(f.code)) return 'definite'
  if (f.reason === 'version_conflict') return 'conflict'
  if (f.reason !== undefined) return 'definite'
  // handler_error without a reason, or handler_timeout.
  return mutating && f.mayHaveCommitted !== false ? 'uncertain' : 'transient'
}

/** Whether the user may ask to run a failed step again. */
export const retryableByUser = (c: FailureClass | undefined): boolean => c === 'transient' || c === 'uncertain'

/** Text that tells the user what to do next. Built from the class, never from raw handler text. */
export function actionFor(c: FailureClass): string {
  switch (c) {
    case 'definite':
      return 'Check the details or your access. Retrying will not help.'
    case 'conflict':
      return 'Someone changed this record after it was read. Review the current values and ask again.'
    case 'transient':
      return 'A temporary error. Use "Retry failed" to try again.'
    case 'uncertain':
      return 'The change may or may not have been saved. Use "Retry failed". The record is checked first, so nothing is written twice.'
  }
}

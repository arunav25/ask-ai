import type { LlmError } from './llm/types.js'

export type ErrorCode =
  | 'validation_error'
  | 'not_found'
  | 'llm_timeout'
  | 'llm_error'
  | 'llm_invalid_output'
  | 'payload_too_large'
  | 'unknown_action'
  | 'input_invalid'
  | 'output_invalid'
  | 'permission_denied'
  | 'handler_error'
  | 'handler_timeout'
  | 'nothing_to_retry'
  | 'run_in_progress'
  | 'internal_error'
  | 'confirmation_required'
  | 'confirmation_not_found'
  | 'confirmation_forbidden'
  | 'stale_confirmation'
  | 'scope_changed'
  | 'confirmation_decided'
  | 'confirmation_in_progress'
  | 'confirmation_expired'
  | 'too_many_targets'
  | 'turn_conflict'
  | 'too_many_streams'

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export function fromLlmError(e: LlmError, details?: unknown): AppError {
  // Provider messages and bodies are never forwarded. Only codes and counts are.
  const extra: Record<string, unknown> = {}
  if (e.info.attempts !== undefined) extra.attempts = e.info.attempts
  if (e.info.status !== undefined) extra.upstreamStatus = e.info.status
  details = { ...(details as object), ...extra }
  switch (e.code) {
    case 'timeout':
      return new AppError('llm_timeout', 'The model took too long to answer.', 504, details)
    case 'invalid_output':
      return new AppError('llm_invalid_output', 'The model returned an unusable answer.', 502, details)
    default:
      return new AppError('llm_error', 'The model could not answer.', 502, details)
  }
}

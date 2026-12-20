import { ActionError } from '../../registry/index.js'

export type CommerceReason =
  | 'not_found'
  | 'version_conflict'
  | 'duplicate'
  | 'invalid_state'
  | 'invalid_input'
  | 'currency_mismatch'
  | 'amount_exceeds_balance'
  | 'allocation_exceeds_payment'
  | 'allocation_exceeds_invoice'
  | 'insufficient_inventory'
  | 'already_converted'
  | 'not_approved'
  | 'archived'
  | 'expired'
  | 'coupon_invalid'
  | 'not_recurring'

export function fail(reason: CommerceReason, message: string, details?: Record<string, unknown>): never {
  throw new ActionError(reason, message, details)
}

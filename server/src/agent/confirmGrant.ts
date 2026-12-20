/**
 * Proof that a user approved an operation. The dispatcher refuses destructive and external
 * actions without one. Only the confirmation service imports `mintGrant`. A grant cannot be
 * built from request data: membership is checked against a module-private set.
 */
export interface ConfirmationGrant {
  readonly confirmationId: string
  readonly actionIds: ReadonlySet<string>
}

const minted = new WeakSet<object>()

export function mintGrant(g: { confirmationId: string; actionIds: Iterable<string> }): ConfirmationGrant {
  const grant = Object.freeze({ confirmationId: g.confirmationId, actionIds: new Set(g.actionIds) })
  minted.add(grant)
  return grant
}

export function isValidGrant(g: unknown, actionId: string): boolean {
  return typeof g === 'object' && g !== null && minted.has(g) && (g as ConfirmationGrant).actionIds.has(actionId)
}

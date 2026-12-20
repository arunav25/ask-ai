import { fail } from './errors.js'

export const QUOTE_NEXT = {
  draft: ['sent', 'expired'],
  sent: ['accepted', 'expired'],
  accepted: ['converted'],
  expired: [],
  converted: [],
} as const
export const INVOICE_NEXT = { draft: ['open', 'void'], open: ['paid', 'void'], paid: ['open'], void: [] } as const
export const SUBSCRIPTION_NEXT = {
  trialing: ['active', 'paused', 'cancelled'],
  active: ['paused', 'cancelled'],
  paused: ['trialing', 'active', 'cancelled'],
  cancelled: [],
} as const
export const ORDER_NEXT = { draft: ['submitted', 'cancelled'], submitted: ['fulfilled', 'cancelled'], fulfilled: [], cancelled: [] } as const
export const REFUND_NEXT = { requested: ['approved', 'rejected'], approved: ['executed', 'rejected'], rejected: [], executed: [] } as const

type Table = Readonly<Record<string, readonly string[]>>

export function canTransition(table: Table, from: string, to: string): boolean {
  return table[from]?.includes(to) ?? false
}

export function assertTransition(table: Table, from: string, to: string, entity: string): void {
  if (!canTransition(table, from, to)) fail('invalid_state', `A ${entity} that is ${from} cannot become ${to}.`, { entity, from, to })
}

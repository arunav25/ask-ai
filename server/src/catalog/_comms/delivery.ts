import type { CommChannel } from '../../domain/comms.js'

/** Simulated network delay between "sent" and "delivered". */
export const DELIVERY_DELAY_MS = { sms: 60_000, email: 30_000 } as const

export type SimulatedSend = { ok: true } | { ok: false; reason: string }

/**
 * Nothing leaves the machine. Test addresses decide the outcome: numbers whose digits end in 0199
 * and email addresses whose local part starts with "bounce" fail. Everything else is accepted.
 */
export function simulateSend(channel: CommChannel, address: string): SimulatedSend {
  if (channel === 'sms') return address.replace(/\D/g, '').endsWith('0199') ? { ok: false, reason: 'carrier_rejected' } : { ok: true }
  return address.toLowerCase().startsWith('bounce') ? { ok: false, reason: 'mailbox_unavailable' } : { ok: true }
}

export type DeliveryState = 'draft' | 'scheduled' | 'queued' | 'delivered' | 'received' | 'failed' | 'cancelled'
export interface DeliveryView {
  state: DeliveryState
  at: string | null
  reason: string | null
}

/** Pure derivation on read. "delivered" is never stored, so reading changes nothing. */
export function deliveryView(row: { status: string; sentAt: string | null; failedReason: string | null; scheduledAt?: string | null }, channel: CommChannel, now: Date): DeliveryView {
  switch (row.status) {
    case 'sent': {
      const due = Date.parse(row.sentAt ?? '') + DELIVERY_DELAY_MS[channel]
      return now.getTime() >= due ? { state: 'delivered', at: new Date(due).toISOString(), reason: null } : { state: 'queued', at: row.sentAt, reason: null }
    }
    case 'failed':
      return { state: 'failed', at: null, reason: row.failedReason }
    case 'scheduled':
      return { state: 'scheduled', at: row.scheduledAt ?? null, reason: null }
    case 'received':
      return { state: 'received', at: row.sentAt, reason: null }
    case 'cancelled':
      return { state: 'cancelled', at: null, reason: null }
    default:
      return { state: 'draft', at: null, reason: null }
  }
}

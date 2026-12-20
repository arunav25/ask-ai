import type { TicketStatus } from './types.js'

/**
 * The J6 reminder rules, as pure functions. The agent reads the facts (invoices, reminder history, open drafts, tickets)
 * through catalog actions and this module decides. No I/O, no clock, no model.
 */
export type SkipReason = 'reminded_this_week' | 'open_ticket' | 'unverified'

export interface ReminderInvoice {
  id: string
  contactId: string
}

export interface OpenDraft {
  invoiceId: string
  emailId: string
  version: number
}

/** What the reads said about one customer. `unknown` means the read failed or was cut short. The customer is then skipped. */
export interface CustomerFacts {
  remindedThisWeek: boolean | 'unknown'
  openTicket: boolean | 'unknown'
  openDrafts: OpenDraft[]
}

export interface SkipRules {
  remindedThisWeek: boolean
  openTicket: boolean
}

export interface ReminderDecision {
  /** Invoices that get a new draft. */
  drafts: Array<{ invoiceId: string; contactId: string }>
  /** Invoices that already hold an open reminder draft. Nothing is created. */
  existing: Array<{ invoiceId: string; emailId: string }>
  /** Drafts of this run that belong to a customer who is now skipped for an open ticket. They need approval to be withdrawn. */
  withdraw: Array<{ invoiceId: string; contactId: string; emailId: string; version: number }>
  skipped: Array<{ contactId: string; invoiceIds: string[]; reason: SkipReason }>
  /** Overdue invoices that were not in the page that was read, or over the cap. */
  notRead: number
}

export const REMINDER_POLICY = { maxInvoices: 25 } as const

/** A ticket still needs work unless it is resolved or closed. */
export const isOpenTicket = (status: TicketStatus): boolean => status === 'open' || status === 'pending' || status === 'in_progress'

export function decideReminders(i: {
  invoices: readonly ReminderInvoice[]
  /** Overdue invoices in total, as the read reported them. */
  total: number
  facts: ReadonlyMap<string, CustomerFacts>
  skip: SkipRules
  /** Email ids of drafts this conversation's earlier run created. Only these may be withdrawn. */
  runDrafts: ReadonlySet<string>
  cap?: number
}): ReminderDecision {
  const cap = i.cap ?? REMINDER_POLICY.maxInvoices
  const used = i.invoices.slice(0, cap)
  const out: ReminderDecision = { drafts: [], existing: [], withdraw: [], skipped: [], notRead: Math.max(i.total, i.invoices.length) - used.length }
  const skippedBy = new Map<string, { reason: SkipReason; invoiceIds: string[] }>()
  const verdict = new Map<string, SkipReason | undefined>()
  const judge = (contactId: string): SkipReason | undefined => {
    const f = i.facts.get(contactId)
    if (!f) return 'unverified'
    if (i.skip.remindedThisWeek && f.remindedThisWeek === 'unknown') return 'unverified'
    if (i.skip.remindedThisWeek && f.remindedThisWeek) return 'reminded_this_week'
    if (i.skip.openTicket && f.openTicket === 'unknown') return 'unverified'
    if (i.skip.openTicket && f.openTicket) return 'open_ticket'
    return undefined
  }
  for (const inv of used) {
    if (!verdict.has(inv.contactId)) verdict.set(inv.contactId, judge(inv.contactId))
    const reason = verdict.get(inv.contactId)
    if (reason) {
      const s = skippedBy.get(inv.contactId) ?? { reason, invoiceIds: [] }
      s.invoiceIds.push(inv.id)
      skippedBy.set(inv.contactId, s)
      continue
    }
    const open = i.facts.get(inv.contactId)?.openDrafts.find((d) => d.invoiceId === inv.id)
    if (open) out.existing.push({ invoiceId: inv.id, emailId: open.emailId })
    else out.drafts.push({ invoiceId: inv.id, contactId: inv.contactId })
  }
  for (const [contactId, s] of skippedBy) {
    out.skipped.push({ contactId, invoiceIds: s.invoiceIds, reason: s.reason })
    if (s.reason !== 'open_ticket') continue
    for (const d of i.facts.get(contactId)?.openDrafts ?? []) {
      if (i.runDrafts.has(d.emailId)) out.withdraw.push({ invoiceId: d.invoiceId, contactId, emailId: d.emailId, version: d.version })
    }
  }
  return out
}

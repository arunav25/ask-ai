import { type Interval, type LeadReason, POLICY, daysBetween, localDateOf } from './policy.js'

export type OutreachState = 'never' | 'awaiting_reply' | 'replied'

export interface LeadFacts {
  id: string
  createdAt: string
  campaignId: string | null
  source: string | null
  firstOutboundAt: string | null
  lastInboundAt: string | null
  hasActiveBooking: boolean
}
export interface EligibilityRules {
  window?: Interval
  campaignId?: string
  source?: string
  excludeReplied: boolean
  excludeActiveBooking: boolean
  /** Keep only leads that were contacted and are silent for at least this many whole local days. */
  quietDays?: number
  now?: Date
  tz?: string
}
export interface ClassifyResult {
  eligible: Array<LeadFacts & { outreach: OutreachState }>
  excluded: Array<{ leadId: string; reason: LeadReason }>
  /** Subset of eligible, for reporting. */
  neverContacted: string[]
}

/** A reply is an inbound message strictly after the first outbound one. Inbound before outreach is not a reply. */
export function outreachState(f: Pick<LeadFacts, 'firstOutboundAt' | 'lastInboundAt'>): OutreachState {
  if (f.firstOutboundAt === null) return 'never'
  return f.lastInboundAt !== null && f.lastInboundAt > f.firstOutboundAt ? 'replied' : 'awaiting_reply'
}

/** First matching reason wins: window, campaign, replied, booked, quiet. Pure. */
export function classifyLeads(leads: readonly LeadFacts[], rules: EligibilityRules): ClassifyResult {
  const eligible: ClassifyResult['eligible'] = []
  const excluded: ClassifyResult['excluded'] = []
  for (const l of leads) {
    const outreach = outreachState(l)
    const reason = ((): LeadReason | null => {
      if (rules.window && !(l.createdAt >= rules.window.start && l.createdAt < rules.window.end)) return 'outside_window'
      if ((rules.campaignId !== undefined && l.campaignId !== rules.campaignId) || (rules.source !== undefined && l.source !== rules.source)) return 'wrong_campaign'
      if (rules.excludeReplied && outreach === 'replied') return 'replied'
      if (rules.excludeActiveBooking && l.hasActiveBooking) return 'booked'
      if (rules.quietDays !== undefined) {
        if (outreach === 'never') return POLICY.neverContacted === 'include' ? null : 'not_quiet'
        const now = rules.now ?? new Date()
        const tz = rules.tz ?? 'UTC'
        const quiet = daysBetween(localDateOf(new Date(l.firstOutboundAt as string), tz), localDateOf(now, tz))
        if (quiet < rules.quietDays) return 'not_quiet'
      }
      return null
    })()
    if (reason) excluded.push({ leadId: l.id, reason })
    else eligible.push({ ...l, outreach })
  }
  return { eligible, excluded, neverContacted: eligible.filter((l) => l.outreach === 'never').map((l) => l.id) }
}

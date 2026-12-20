import { describe, expect, it } from 'vitest'
import { assignLeads } from '../../src/domain/assignment.js'
import { renderDates, workspaceDates } from '../../src/domain/dates.js'
import { type LeadFacts, classifyLeads, outreachState } from '../../src/domain/leadEligibility.js'
import { LEAD_REASONS, POLICY, REASON_TEXT, UNASSIGNED_REASONS, UNASSIGNED_TEXT } from '../../src/domain/policy.js'

const NY = 'America/New_York'
const lead = (id: string, o: Partial<LeadFacts> = {}): LeadFacts => ({ id, createdAt: '2025-12-30T12:00:00.000Z', campaignId: null, source: null, firstOutboundAt: null, lastInboundAt: null, hasActiveBooking: false, ...o })

describe('workspaceDates', () => {
  it('resolves today, tomorrow and last week in the workspace timezone (Monday start, half-open)', () => {
    const d = workspaceDates(new Date('2026-01-05T09:00:00Z'), NY)
    expect(d).toMatchObject({ today: '2026-01-05', weekday: 'Mon', tomorrow: '2026-01-06', lastWeekLocal: { from: '2025-12-29', to: '2026-01-05' } })
    expect(d.lastWeek).toEqual({ start: '2025-12-29T05:00:00.000Z', end: '2026-01-05T05:00:00.000Z' })
    expect(renderDates(d)).toContain('tomorrow=2026-01-06')
  })
  it('is still Sunday locally just before Monday midnight, so last week has not moved', () => {
    const d = workspaceDates(new Date('2026-01-05T04:59:59.999Z'), NY)
    expect(d.today).toBe('2026-01-04')
    expect(d.lastWeekLocal).toEqual({ from: '2025-12-22', to: '2025-12-29' })
    expect(workspaceDates(new Date('2026-01-05T05:00:00.000Z'), NY).lastWeekLocal.from).toBe('2025-12-29')
  })
  it('uses the local calendar across a DST change (a 23 hour day)', () => {
    const d = workspaceDates(new Date('2026-03-09T12:00:00Z'), NY) // Monday after the 8 March spring forward
    expect(d.lastWeek).toEqual({ start: '2026-03-02T05:00:00.000Z', end: '2026-03-09T04:00:00.000Z' })
    expect(d.tomorrow).toBe('2026-03-10')
    const fall = workspaceDates(new Date('2026-11-02T12:00:00Z'), NY)
    expect(fall.lastWeek.end).toBe('2026-11-02T05:00:00.000Z')
  })
  it('keeps the window edges half-open for leads', () => {
    const w = workspaceDates(new Date('2026-01-05T09:00:00Z'), NY).lastWeek
    const r = classifyLeads([lead('start', { createdAt: w.start }), lead('before', { createdAt: '2025-12-29T04:59:59.999Z' }), lead('end', { createdAt: w.end }), lead('last', { createdAt: '2026-01-05T04:59:59.999Z' })], { window: w, excludeReplied: false, excludeActiveBooking: false })
    expect(r.eligible.map((l) => l.id)).toEqual(['start', 'last'])
    expect(r.excluded).toEqual([{ leadId: 'before', reason: 'outside_window' }, { leadId: 'end', reason: 'outside_window' }])
  })
})

describe('reply and booking rules', () => {
  it('counts only an inbound message strictly after the first outreach as a reply', () => {
    expect(outreachState({ firstOutboundAt: null, lastInboundAt: null })).toBe('never')
    expect(outreachState({ firstOutboundAt: null, lastInboundAt: '2026-01-01T00:00:00Z' })).toBe('never')
    expect(outreachState({ firstOutboundAt: '2026-01-02T00:00:00Z', lastInboundAt: '2026-01-01T00:00:00Z' })).toBe('awaiting_reply')
    expect(outreachState({ firstOutboundAt: '2026-01-02T00:00:00Z', lastInboundAt: '2026-01-02T00:00:00Z' })).toBe('awaiting_reply')
    expect(outreachState({ firstOutboundAt: '2026-01-02T00:00:00Z', lastInboundAt: '2026-01-02T00:00:01Z' })).toBe('replied')
  })
  it('excludes replied and booked leads with the first matching reason and reports never-contacted leads', () => {
    const r = classifyLeads(
      [lead('replied', { firstOutboundAt: '2026-01-01T00:00:00Z', lastInboundAt: '2026-01-02T00:00:00Z' }), lead('booked', { hasActiveBooking: true }), lead('both', { firstOutboundAt: '2026-01-01T00:00:00Z', lastInboundAt: '2026-01-02T00:00:00Z', hasActiveBooking: true }), lead('never'), lead('waiting', { firstOutboundAt: '2026-01-01T00:00:00Z' })],
      { excludeReplied: true, excludeActiveBooking: true },
    )
    expect(r.excluded).toEqual([{ leadId: 'replied', reason: 'replied' }, { leadId: 'booked', reason: 'booked' }, { leadId: 'both', reason: 'replied' }])
    expect(r.eligible.map((l) => l.id)).toEqual(['never', 'waiting'])
    expect(r.neverContacted).toEqual(['never'])
  })
  it('applies the quiet-days rule in whole local days', () => {
    const now = new Date('2026-01-05T09:00:00Z')
    const r = classifyLeads([lead('quiet', { firstOutboundAt: '2026-01-02T12:00:00Z' }), lead('recent', { firstOutboundAt: '2026-01-03T12:00:00Z' }), lead('never')], { excludeReplied: true, excludeActiveBooking: true, quietDays: 3, now, tz: NY })
    expect(r.eligible.map((l) => l.id)).toEqual(['quiet', 'never'])
    expect(r.excluded).toEqual([{ leadId: 'recent', reason: 'not_quiet' }])
  })
  it('keeps every reason in the closed set described in plain text', () => {
    for (const r of LEAD_REASONS) expect(REASON_TEXT[r].length).toBeGreaterThan(10)
  })
})

describe('assignLeads', () => {
  const rep = (userId: string, openTasks: number, o: { active?: boolean; unavailable?: boolean } = {}) => ({ userId, openTasks, active: o.active ?? true, unavailable: o.unavailable ?? false })
  const leads = ['a', 'b', 'c', 'd'].map((id) => ({ id, version: 1 }))
  it('picks the least loaded rep, breaks ties on user id and counts assignments of the same run', () => {
    const r = assignLeads(leads, [rep('u-b', 1), rep('u-a', 1)])
    expect(r.assignments.map((x) => x.ownerId)).toEqual(['u-a', 'u-b', 'u-a', 'u-b'])
    expect(r.unassigned).toEqual([])
  })
  it('skips inactive, unavailable and overloaded reps, and leaves the rest unassigned with a reason', () => {
    const r = assignLeads(leads, [rep('u-a', 3), rep('u-off', 0, { unavailable: true }), rep('u-gone', 0, { active: false }), rep('u-full', 5)])
    expect(r.assignments.map((x) => `${x.leadId}:${x.ownerId}`)).toEqual(['a:u-a', 'b:u-a'])
    expect(r.unassigned).toEqual([{ leadId: 'c', reason: 'rep_overloaded' }, { leadId: 'd', reason: 'rep_overloaded' }])
  })
  it('reports no_eligible_rep when nobody is active and available', () => {
    const r = assignLeads(leads, [rep('u-off', 0, { unavailable: true }), rep('u-gone', 0, { active: false })])
    expect(r.assignments).toEqual([])
    expect(r.unassigned.map((u) => u.reason)).toEqual(['no_eligible_rep', 'no_eligible_rep', 'no_eligible_rep', 'no_eligible_rep'])
  })
})

describe('reasons a lead stays unassigned', () => {
  it('has text for every reason, and the cap text names the cap', () => {
    for (const r of UNASSIGNED_REASONS) expect(UNASSIGNED_TEXT[r]).toBeTruthy()
    expect(UNASSIGNED_TEXT.over_cap).toContain(String(POLICY.maxFanOutLeads))
    expect(UNASSIGNED_TEXT.no_eligible_rep).toBe(REASON_TEXT.no_eligible_rep)
    expect(LEAD_REASONS).not.toContain('over_cap')
  })
})

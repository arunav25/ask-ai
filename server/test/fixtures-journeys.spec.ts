import { describe, expect, it } from 'vitest'
import { POLICY, pickRep, weekBounds } from '../src/domain/policy.js'
import { createRepos } from '../src/storage/repos/index.js'
import { SEED_CLOCK_ISO, SEED_FIXTURE_IDS as F } from '../src/storage/fixtures/index.js'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { seededDb } from './helpers.js'

const now = new Date(SEED_CLOCK_ISO)
const { db } = seededDb()
const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('x'))
const q = r.queries
const tz = q.workspaceTimezone()
const ids = (xs: Array<{ id: string }>) => xs.map((x) => x.id)

describe('J3 bookings', () => {
  it('separates active bookings from unbooked, cancelled-only and completed', () => {
    const booked = (id: string) => q.hasActiveBooking(id)
    expect(F.j3Booked.every(booked)).toBe(true)
    expect([...F.j3Unbooked, ...F.j3CancelledOnly, ...F.j3Completed].some(booked)).toBe(false)
    expect(r.appointments.find({ leadId: 'lead-j3-cancelled-only-1' })?.status).toBe('cancelled')
  })
})

describe('J4 last week and replies', () => {
  const last = weekBounds(now, tz, -1)
  const inWindow = q.leadsCreatedBetween(last)
  it('is Monday start, half open, in the workspace timezone', () => {
    expect(tz).toBe('America/New_York')
    expect(last).toEqual({ start: '2025-12-29T05:00:00.000Z', end: '2026-01-05T05:00:00.000Z' })
    const got = ids(inWindow).filter((i) => i.startsWith('lead-j4-'))
    expect(got.sort()).toEqual([...F.j4Window].sort())
    expect(got).toContain('lead-j4-edge-start')
    for (const out of F.j4Outside) expect(got).not.toContain(out)
  })
  it('classifies reply direction relative to outreach', () => {
    const s = (id: string) => q.lastInboundAfterOutreach(id)
    expect(s('lead-j4-replied-1')).toBe('replied')
    expect(s('lead-j4-outbound-only-1')).toBe('no_reply')
    expect(s('lead-j4-inbound-before-1')).toBe('no_reply')
    expect(s('lead-j4-never-1')).toBe('never_contacted')
  })
  it('has booked and unbooked leads in the window', () => {
    expect(q.hasActiveBooking('lead-j4-booked-fb')).toBe(true)
    expect(q.hasActiveBooking('lead-j4-never-1')).toBe(false)
  })
  it('lists eligible reps and exhausts them', () => {
    const cands = q.eligibleReps('team-sales', now)
    expect(cands.map((c) => [c.userId, c.openTasks])).toEqual([['u-rep-ana', 1], ['u-rep-ben', 1], ['u-rep-cleo', 5]])
    expect(pickRep(cands, new Map())).toBe('u-rep-ana') // tie with Ben, lower id wins
    const assigned = new Map<string, number>()
    const picks = inWindow.slice(0, 10).map(() => {
      const p = pickRep(cands, assigned)
      if (p) assigned.set(p, (assigned.get(p) ?? 0) + 1)
      return p
    })
    expect(picks.filter((p) => p === null)).toHaveLength(2)
    expect(assigned.get('u-rep-ana')).toBe(4)
    expect(assigned.get('u-rep-ben')).toBe(4)
    expect(q.eligibleReps('team-support', now)).toEqual([])
    expect(r.users.getOrThrow('u-rep-dev').active).toBe(false)
  })
})

describe('J5 Facebook leads', () => {
  it('filters by external campaign id inside last week', () => {
    const fb = q.leadsCreatedBetween(weekBounds(now, tz, -1), { campaignExternalId: F.facebookCampaign })
    expect(ids(fb)).toEqual([
      'lead-j4-replied-1', 'lead-j4-outbound-only-1', 'lead-j4-inbound-before-1', 'lead-j4-never-3-fb', 'lead-j4-booked-fb',
    ])
    expect(q.leadsCreatedBetween({ start: '2000-01-01T00:00:00Z', end: '2030-01-01T00:00:00Z' }, { campaignExternalId: F.facebookCampaign })).toContainEqual(expect.objectContaining({ id: 'lead-j5-fb-old' }))
  })
  it('has prior run tasks with idempotency keys', () => {
    const t = q.tasksForLeads(['lead-j4-never-1', 'lead-j4-never-2', 'lead-j4-outbound-only-1'])
    expect(ids(t)).toEqual(['task-prior-1', 'task-prior-2', 'task-prior-3'])
    expect(t.every((x) => x.dueDate === '2026-01-06' && x.idempotencyKey)).toBe(true)
  })
})

describe('J6 overdue invoices', () => {
  const overdue = q.overdueInvoices({ moreThanDays: POLICY.overdueMoreThanDays, now })
  it('excludes exactly 15 days and includes 16', () => {
    const got = ids(overdue)
    expect(got).not.toContain('inv-j6-d14')
    expect(got).not.toContain('inv-j6-d15')
    expect(got).toContain('inv-j6-d16')
    expect(r.invoices.getOrThrow('inv-j6-d15').dueDate).toBe('2025-12-21')
    expect(r.invoices.getOrThrow('inv-j6-d16').dueDate).toBe('2025-12-20')
  })
  it('excludes paid, void and draft invoices', () => {
    expect(ids(overdue).filter((i) => /paid|void|draft$/.test(i))).toEqual([])
  })
  it('decides reminders per customer, this week, sent only', () => {
    const week = weekBounds(now, tz)
    const reminded = (invId: string) => q.customerRemindedBetween(r.invoices.getOrThrow(invId).contactId, week)
    expect(reminded('inv-j6-d16-reminded-week')).toBe(true)
    expect(reminded('inv-j6-d19-same-customer')).toBe(true) // same customer, other invoice
    expect(reminded('inv-j6-d17-reminded-lastweek')).toBe(false) // Sunday 23:30 local is last week
    expect(reminded('inv-j6-d18-draft-reminder-only')).toBe(false)
    expect(reminded('inv-j6-d20-never-reminded')).toBe(false)
    expect(ids(overdue.filter((i) => !reminded(i.id)))).toEqual([
      'inv-j6-d20-never-reminded', 'inv-j6-d18-draft-reminder-only', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d16',
    ])
  })
  it('has a reminder template wired to the workspace and only the named sent emails', () => {
    expect(r.workspace.get().reminderTemplateId).toBe('tpl-invoice-reminder')
    expect(r.templates.getOrThrow('tpl-invoice-reminder').body).toContain('{{invoice.number}}')
    // Comms fixtures (email-c-*) are outside the J6 data set.
    expect(ids(r.emails.list({ where: { status: 'sent' } })).filter((x) => !x.startsWith('email-c-'))).toEqual([
      'email-hist-chen', 'email-rem-lastweek-1', 'email-rem-lastweek-2', 'email-rem-week',
    ])
  })
})

describe('J7 two Sarahs', () => {
  it('differ in company, email and owner', () => {
    const [a, b] = r.contacts.findByName('Sarah')
    expect(a && b).toBeTruthy()
    expect(a?.companyId).not.toBe(b?.companyId)
    expect(a?.email).not.toBe(b?.email)
    expect(a?.ownerId).not.toBe(b?.ownerId)
    expect(r.contacts.findByName('Omar')).toHaveLength(1)
  })
})

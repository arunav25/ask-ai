import { describe, expect, it } from 'vitest'
import { assignLeads, expandAssignment, repCandidatesOf } from '../../src/domain/assignment.js'
import { POLICY } from '../../src/domain/policy.js'

const rep = (userId: string, openTasks = 0, over: Partial<{ active: boolean; unavailable: boolean }> = {}) => ({ userId, active: true, unavailable: false, openTasks, ...over })
const leads = (n: number, ownerId: string | null = null) => Array.from({ length: n }, (_, i) => ({ id: `l${String(i + 1).padStart(2, '0')}`, version: 1, ownerId }))
const none = new Set<string>()

describe('expandAssignment', () => {
  it('gives each lead to the least loaded rep, breaks ties by id and counts assignments of the same run', () => {
    const r = expandAssignment({ audience: leads(5), audienceTotal: 5, reps: [rep('u-b', 1), rep('u-a', 1), rep('u-c', 0)], exclusions: none })
    expect(r.assignments.map((a) => a.ownerId)).toEqual(['u-c', 'u-a', 'u-b', 'u-c', 'u-a'])
    expect(r.unassigned).toEqual([])
    expect(r.notRead).toBe(0)
  })
  it('stops at the overload threshold: 4 open tasks takes one lead, 5 takes none', () => {
    const r = expandAssignment({ audience: leads(3), audienceTotal: 3, reps: [rep('u-a', POLICY.overloadThreshold - 1), rep('u-b', POLICY.overloadThreshold)], exclusions: none })
    expect(r.assignments.map((a) => [a.leadId, a.ownerId])).toEqual([['l01', 'u-a']])
    expect(r.unassigned).toEqual([
      { leadId: 'l02', reason: 'rep_overloaded' },
      { leadId: 'l03', reason: 'rep_overloaded' },
    ])
  })
  it('names no_eligible_rep when nobody is active and available, and rep_overloaded when reps exist at the limit', () => {
    const off = expandAssignment({ audience: leads(2), audienceTotal: 2, reps: [rep('u-a', 0, { active: false }), rep('u-b', 0, { unavailable: true })], exclusions: none })
    expect(off.unassigned.map((u) => u.reason)).toEqual(['no_eligible_rep', 'no_eligible_rep'])
    const full = expandAssignment({ audience: leads(1), audienceTotal: 1, reps: [rep('u-a', 9)], exclusions: none })
    expect(full.unassigned.map((u) => u.reason)).toEqual(['rep_overloaded'])
    expect(expandAssignment({ audience: leads(1), audienceTotal: 1, reps: [], exclusions: none }).unassigned.map((u) => u.reason)).toEqual(['no_eligible_rep'])
  })
  it('assigns the first 25 and reports every further lead as over the cap, untouched', () => {
    const reps = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => rep(`u-${x}`))
    const r = expandAssignment({ audience: leads(26), audienceTotal: 26, reps, exclusions: none })
    expect(r.assignments).toHaveLength(25)
    expect(r.unassigned).toEqual([{ leadId: 'l26', reason: 'over_cap' }])
    expect(r.assignments.map((a) => a.leadId)).not.toContain('l26')
  })
  it('reports leads the search did not return as notRead', () => {
    expect(expandAssignment({ audience: leads(10), audienceTotal: 40, reps: [rep('u-a')], exclusions: none }).notRead).toBe(30)
  })
  it('leaves excluded and already owned leads alone and says why; the cap counts only the rest', () => {
    const audience = [...leads(2), { id: 'owned', version: 1, ownerId: 'u-z' }]
    const r = expandAssignment({ audience, audienceTotal: 3, reps: [rep('u-a')], exclusions: new Set(['l01']) })
    expect(r.assignments.map((a) => a.leadId)).toEqual(['l02'])
    expect(r.unassigned).toEqual([
      { leadId: 'l01', reason: 'skipped_by_guard', detail: 'You excluded this lead earlier.' },
      { leadId: 'owned', reason: 'skipped_by_guard', detail: 'The lead already has an owner.' },
    ])
  })
  it('puts every audience lead in exactly one place', () => {
    const audience = leads(30)
    const r = expandAssignment({ audience, audienceTotal: 30, reps: [rep('u-a', 3), rep('u-b', 4)], exclusions: new Set(['l03']) })
    const all = [...r.assignments.map((a) => a.leadId), ...r.unassigned.map((u) => u.leadId)]
    expect(all.sort()).toEqual(audience.map((l) => l.id).sort())
  })
  it('does not read any owner a caller might hold: the same input gives the same result', () => {
    const a = expandAssignment({ audience: leads(8), audienceTotal: 8, reps: [rep('u-a'), rep('u-b', 2)], exclusions: none })
    const b = expandAssignment({ audience: leads(8), audienceTotal: 8, reps: [rep('u-b', 2), rep('u-a')], exclusions: none })
    expect(b).toEqual(a)
  })
  it('agrees with assignLeads', () => {
    const reps = [rep('u-a', 1), rep('u-b', 3)]
    expect(expandAssignment({ audience: leads(6), audienceTotal: 6, reps, exclusions: none }).assignments).toEqual(assignLeads(leads(6), reps).assignments)
  })
})

describe('repCandidatesOf', () => {
  const m = { userId: 'u', userActive: true, memberActive: true, availableToday: true, onTimeOff: false, openTasks: 2 }
  it('maps a workload member to a candidate', () => {
    expect(repCandidatesOf([m])).toEqual([{ userId: 'u', active: true, unavailable: false, openTasks: 2 }])
  })
  it('is inactive when the user or the membership is inactive, and unavailable when off today or on time off', () => {
    expect(repCandidatesOf([{ ...m, userActive: false }])[0]?.active).toBe(false)
    expect(repCandidatesOf([{ ...m, memberActive: false }])[0]?.active).toBe(false)
    expect(repCandidatesOf([{ ...m, availableToday: false }])[0]?.unavailable).toBe(true)
    expect(repCandidatesOf([{ ...m, onTimeOff: true }])[0]?.unavailable).toBe(true)
  })
})

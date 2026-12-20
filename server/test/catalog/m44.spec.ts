import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })
const chen = 'contact-sarah-chen'

describe('M44 memberships', () => {
  it('M44.A01 creates an active plan with a unique name', async () => {
    const p = await h.ok('M44.A01', { name: 'Silver', durationDays: 30 })
    expect(h.repos().plans.get(p.id)).toMatchObject({ status: 'active', durationDays: 30 })
    await h.reason('M44.A01', { name: 'Silver' }, 'conflict')
    await h.invalid('M44.A01', { name: 'x', durationDays: 0 }, 'durationDays')
  })

  it('M44.A02 resolves entitlements to course and community titles', async () => {
    const p = await h.ok('M44.A02', { planId: 'plan-gold' })
    expect(p.entitlements.map((e: { targetTitle: string }) => e.targetTitle).sort()).toEqual(['Customer Hub', 'Customer Onboarding'])
  })
  it('M44.A02 rejects unknown plans', async () => {
    await h.reason('M44.A02', { planId: 'nope' }, 'not_found')
    await h.invalid('M44.A02', {}, 'planId')
  })

  it('M44.A03 lists plans with entitlement counts and an empty page when nothing matches', async () => {
    const l = await h.ok('M44.A03', {})
    expect(l.items).toMatchObject([{ id: 'plan-basic', entitlementCount: 1 }, { id: 'plan-gold', entitlementCount: 2 }])
    expect((await h.ok('M44.A03', { query: 'gol' })).total).toBe(1)
    expect(await h.ok('M44.A03', { status: 'archived' })).toMatchObject({ items: [], total: 0 })
  })
  it('M44.A03 validates filters', async () => {
    await h.invalid('M44.A03', { status: 'old' }, 'status')
    await h.invalid('M44.A03', { limit: 100 }, 'limit')
  })

  it('M44.A04 updates the description', async () => {
    const p = await h.ok('M44.A04', { planId: 'plan-basic', description: 'Better', expectedVersion: 1 })
    expect(p.version).toBe(2)
    expect(h.repos().plans.get('plan-basic')?.description).toBe('Better')
  })
  it('M44.A04 rejects stale versions and unknown plans', async () => {
    await h.reason('M44.A04', { planId: 'plan-basic', description: 'x', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M44.A04', { planId: 'nope', description: 'x' }, 'not_found')
    await h.invalid('M44.A04', { planId: 'plan-basic' }, 'description')
  })

  it('M44.A05 adds an entitlement and returns the existing one on a duplicate', async () => {
    const a = await h.ok('M44.A05', { planId: 'plan-basic', targetKind: 'course', targetId: 'course-advanced' })
    expect(a.created).toBe(true)
    const b = await h.ok('M44.A05', { planId: 'plan-basic', targetKind: 'course', targetId: 'course-advanced' })
    expect(b).toMatchObject({ created: false, entitlement: { id: a.entitlement.id } })
    expect(h.repos().entitlements.count({ planId: 'plan-basic' })).toBe(2)
  })
  it('M44.A05 rejects unknown targets and plans and kinds', async () => {
    await h.reason('M44.A05', { planId: 'plan-basic', targetKind: 'course', targetId: 'comm-customers' }, 'not_found')
    await h.reason('M44.A05', { planId: 'plan-basic', targetKind: 'community', targetId: 'nope' }, 'not_found')
    await h.reason('M44.A05', { planId: 'nope', targetKind: 'course', targetId: 'course-advanced' }, 'not_found')
    await h.invalid('M44.A05', { planId: 'plan-basic', targetKind: 'event', targetId: 'x' }, 'targetKind')
  })

  it('M44.A06 removes an entitlement and access disappears', async () => {
    expect((await h.ok('M44.A10', { contactId: chen, targetKind: 'community', targetId: 'comm-customers' })).allowed).toBe(true)
    expect(await h.ok('M44.A06', { entitlementId: 'ent-gold-comm' })).toEqual({ removed: true, planId: 'plan-gold' })
    expect(h.repos().entitlements.get('ent-gold-comm')).toBeUndefined()
    expect(await h.ok('M44.A10', { contactId: chen, targetKind: 'community', targetId: 'comm-customers' })).toMatchObject({ allowed: false, reason: 'no_entitlement' })
  })
  it('M44.A06 rejects unknown entitlements, including a repeat', async () => {
    await h.ok('M44.A06', { entitlementId: 'ent-gold-comm' })
    await h.reason('M44.A06', { entitlementId: 'ent-gold-comm' }, 'not_found')
    await h.invalid('M44.A06', {}, 'entitlementId')
  })

  it('M44.A07 grants a membership with the plan default expiry', async () => {
    const g = await h.ok('M44.A07', { contactId: 'contact-j3-unbooked-2', planId: 'plan-gold' })
    expect(g).toMatchObject({ created: true, membership: { status: 'active', expiresAt: rel(365) } })
    expect(h.repos().memberships.get(g.membership.id)?.planId).toBe('plan-gold')
    expect((await h.ok('M44.A07', { contactId: 'contact-j3-unbooked-2', planId: 'plan-gold' })).created).toBe(false)
  })
  it('M44.A07 reactivates revoked and renews expired memberships', async () => {
    const r = await h.ok('M44.A07', { contactId: 'contact-unique-omar', planId: 'plan-gold' })
    expect(r).toMatchObject({ created: true, membership: { id: 'ms-omar', status: 'active', revokedAt: null, expiresAt: rel(365) } })
    const e = await h.ok('M44.A07', { contactId: 'contact-sarah-okafor', planId: 'plan-gold', expiresAt: rel(30) })
    expect(e).toMatchObject({ created: false, membership: { id: 'ms-okafor', expiresAt: rel(30) } })
  })
  it('M44.A07 rejects unknown ids and bad dates', async () => {
    await h.reason('M44.A07', { contactId: 'nope', planId: 'plan-gold' }, 'not_found')
    await h.reason('M44.A07', { contactId: chen, planId: 'nope' }, 'not_found')
    await h.reason('M44.A07', { contactId: 'contact-j3-unbooked-2', planId: 'plan-gold', invoiceId: 'nope' }, 'not_found')
    await h.invalid('M44.A07', { contactId: chen, planId: 'plan-gold', expiresAt: 'x' }, 'expiresAt')
  })

  it('M44.A08 sets expiry and the clock decides access at the boundary', async () => {
    await h.ok('M44.A08', { membershipId: 'ms-chen', expiresAt: rel(0, 1) })
    expect((await h.ok('M44.A10', { contactId: chen, targetKind: 'course', targetId: 'course-onboarding' })).allowed).toBe(true)
    await h.ok('M44.A08', { membershipId: 'ms-chen', expiresAt: rel(0) })
    expect(await h.ok('M44.A10', { contactId: chen, targetKind: 'course', targetId: 'course-onboarding' })).toMatchObject({ allowed: false, reason: 'expired' })
    expect((await h.ok('M44.A08', { membershipId: 'ms-chen', expiresAt: null })).expiresAt).toBeNull()
  })
  it('M44.A08 rejects revoked, stale and unknown memberships', async () => {
    await h.reason('M44.A08', { membershipId: 'ms-omar', expiresAt: null }, 'invalid_state')
    await h.reason('M44.A08', { membershipId: 'ms-chen', expiresAt: null, expectedVersion: 5 }, 'version_conflict')
    await h.reason('M44.A08', { membershipId: 'nope', expiresAt: null }, 'not_found')
    await h.invalid('M44.A08', { membershipId: 'ms-chen' }, 'expiresAt')
  })

  it('M44.A09 revokes a membership and access is denied', async () => {
    const m = await h.ok('M44.A09', { membershipId: 'ms-chen' })
    expect(m).toMatchObject({ status: 'revoked', revokedAt: rel(0) })
    expect(await h.ok('M44.A10', { contactId: chen, targetKind: 'course', targetId: 'course-onboarding' })).toMatchObject({ allowed: false, reason: 'revoked' })
    expect((await h.ok('M44.A09', { membershipId: 'ms-chen' })).version).toBe(m.version)
  })
  it('M44.A09 rejects stale versions and unknown memberships', async () => {
    await h.reason('M44.A09', { membershipId: 'ms-chen', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M44.A09', { membershipId: 'nope' }, 'not_found')
    await h.invalid('M44.A09', { membershipId: '' }, 'membershipId')
  })

  it('M44.A10 explains every access outcome', async () => {
    expect(await h.ok('M44.A10', { contactId: chen, targetKind: 'course', targetId: 'course-onboarding' })).toEqual({ allowed: true, reason: 'ok', membershipId: 'ms-chen' })
    expect((await h.ok('M44.A10', { contactId: 'contact-sarah-okafor', targetKind: 'course', targetId: 'course-onboarding' })).reason).toBe('expired')
    expect((await h.ok('M44.A10', { contactId: 'contact-unique-omar', targetKind: 'course', targetId: 'course-onboarding' })).reason).toBe('revoked')
    expect((await h.ok('M44.A10', { contactId: 'contact-j3-unbooked-2', targetKind: 'course', targetId: 'course-onboarding' })).reason).toBe('no_membership')
    expect((await h.ok('M44.A10', { contactId: chen, targetKind: 'course', targetId: 'course-advanced' })).reason).toBe('no_entitlement')
  })
  it('M44.A10 rejects unknown contacts and bad kinds', async () => {
    await h.reason('M44.A10', { contactId: 'nope', targetKind: 'course', targetId: 'x' }, 'not_found')
    await h.invalid('M44.A10', { contactId: chen, targetKind: 'x', targetId: 'x' }, 'targetKind')
  })
})

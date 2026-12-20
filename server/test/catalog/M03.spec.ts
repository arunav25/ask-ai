import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => { h = await catalogHarness() })
afterEach(() => h.close())

const L = 'lead-sarah-chen' // qualified, score 72, owner Ana
const NEW = 'lead-dup-whitfield-b' // status new
const CONTACTED = 'lead-dup-whitfield-a'
const events = (id: string): string[] => h.repos().activityEvents.list({ where: { entityId: id }, orderBy: 'occurredAt' }).map((e) => e.kind)

describe('M03 leads', () => {
  it('M03.A01 smoke: creates a new lead and logs it on the contact timeline', async () => {
    const l = await h.ok('M03.A01', { contactId: 'contact-unique-omar', source: 'event', ownerId: 'u-rep-ben', campaignId: 'camp-newsletter', score: 30 })
    expect(l).toMatchObject({ status: 'new', source: 'event', ownerId: 'u-rep-ben', score: 30, qualification: {}, convertedOpportunityId: null })
    expect(h.repos().leads.getOrThrow(l.id).contactId).toBe('contact-unique-omar')
    expect(events(l.id)).toEqual(['lead.created'])
  })
  it('M03.A01 invalid: missing contact, bad score, unknown references', async () => {
    await h.invalid('M03.A01', {}, 'contactId')
    await h.invalid('M03.A01', { contactId: 'contact-unique-omar', score: 101 }, 'score')
    await h.reason('M03.A01', { contactId: 'nope' }, 'invalid_reference')
    await h.reason('M03.A01', { contactId: 'contact-unique-omar', campaignId: 'nope' }, 'invalid_reference')
    await h.reason('M03.A01', { contactId: 'contact-unique-omar', ownerId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M03.A01', { contactId: 'contact-unique-omar' }, 'invalid_reference', h.otherWorkspace())
  })
  it('M03.A02 smoke: returns a seeded lead with parsed qualification answers', async () => {
    expect(await h.ok('M03.A02', { leadId: L })).toMatchObject({ status: 'qualified', score: 72, ownerId: 'u-rep-ana', qualification: { budget: 'approved', timeline: 'Q1' } })
    expect(await h.ok('M03.A02', { leadId: F.unqualifiedLead })).toMatchObject({ disqualifiedReason: 'No budget this year' })
  })
  it('M03.A02 invalid: bad id, unknown, other workspace', async () => {
    await h.invalid('M03.A02', { leadId: '' }, 'leadId')
    await h.reason('M03.A02', { leadId: 'nope' }, 'not_found')
    await h.reason('M03.A02', { leadId: L }, 'not_found', h.otherWorkspace())
  })
  it('M03.A03 smoke: searches by name, status and score; empty is not an error', async () => {
    const byName = await h.ok('M03.A03', { query: 'whitfield' })
    expect(byName.items.map((x: { id: string }) => x.id).sort()).toEqual([...F.dupLeads].sort())
    expect(byName.items[0].contactName).toBe('Dana Whitfield')
    expect((await h.ok('M03.A03', { status: 'qualified' })).items.map((x: { id: string }) => x.id)).toEqual([L])
    expect((await h.ok('M03.A03', { minScore: 80 })).items.map((x: { id: string }) => x.id)).toEqual([F.convertedLead])
    expect(await h.ok('M03.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M03.A03', { ownerId: 'u-rep-ana', limit: 1 })).nextOffset).toBe(1)
    expect((await h.ok('M03.A03', {}, h.otherWorkspace())).total).toBe(0)
  })
  it('M03.A03 invalid: bad status and offset', async () => {
    await h.invalid('M03.A03', { status: 'hot' }, 'status')
    await h.invalid('M03.A03', { offset: -1 }, 'offset')
  })
  it('M03.A04 smoke: follows allowed transitions and logs them', async () => {
    const l = await h.ok('M03.A04', { leadId: NEW, status: 'contacted' })
    expect(l.status).toBe('contacted')
    expect(h.repos().leads.getOrThrow(NEW).status).toBe('contacted')
    expect(events(NEW)).toContain('lead.status_changed')
    expect((await h.ok('M03.A04', { leadId: NEW, campaignId: null })).campaignId).toBeNull()
  })
  it('M03.A04 invalid: nothing to change, unknown status, forbidden transitions, converted lead, stale version', async () => {
    await h.invalid('M03.A04', { leadId: NEW }, 'status')
    await h.invalid('M03.A04', { leadId: NEW, status: 'converted' }, 'status')
    await h.reason('M03.A04', { leadId: F.unqualifiedLead, status: 'qualified' }, 'invalid_state')
    await h.reason('M03.A04', { leadId: F.convertedLead, status: 'new' }, 'invalid_state')
    await h.reason('M03.A04', { leadId: NEW, campaignId: 'nope' }, 'invalid_reference')
    await h.reason('M03.A04', { leadId: NEW, status: 'contacted', expectedVersion: 6 }, 'version_conflict')
    expect(h.repos().leads.getOrThrow(NEW).status).toBe('new')
  })
  it('M03.A04 smoke: re-opening an unqualified lead clears the reason', async () => {
    const l = await h.ok('M03.A04', { leadId: F.unqualifiedLead, status: 'new' })
    expect(l).toMatchObject({ status: 'new', disqualifiedReason: null })
  })
  it('M03.A05 smoke: assigns and clears the owner', async () => {
    expect((await h.ok('M03.A05', { leadId: NEW, ownerId: 'u-rep-eli' })).ownerId).toBe('u-rep-eli')
    expect(h.repos().leads.getOrThrow(NEW).ownerId).toBe('u-rep-eli')
    expect((await h.ok('M03.A05', { leadId: NEW, ownerId: null })).ownerId).toBeNull()
  })
  it('M03.A05 invalid: unknown or inactive user, converted lead, stale version', async () => {
    await h.invalid('M03.A05', { leadId: NEW }, 'ownerId')
    await h.reason('M03.A05', { leadId: NEW, ownerId: 'nobody' }, 'invalid_reference')
    await h.reason('M03.A05', { leadId: NEW, ownerId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M03.A05', { leadId: F.convertedLead, ownerId: 'u-rep-eli' }, 'invalid_state')
    await h.reason('M03.A05', { leadId: NEW, ownerId: 'u-rep-eli', expectedVersion: 3 }, 'version_conflict')
  })
  it('M03.A06 smoke: sets and clears the source', async () => {
    expect((await h.ok('M03.A06', { leadId: NEW, source: 'trade show' })).source).toBe('trade show')
    expect(h.repos().leads.getOrThrow(NEW).source).toBe('trade show')
    expect((await h.ok('M03.A06', { leadId: NEW, source: null })).source).toBeNull()
  })
  it('M03.A06 invalid: empty or oversized source, stale version', async () => {
    await h.invalid('M03.A06', { leadId: NEW, source: '' }, 'source')
    await h.invalid('M03.A06', { leadId: NEW, source: 'x'.repeat(201) }, 'source')
    await h.reason('M03.A06', { leadId: NEW, source: 'a', expectedVersion: 2 }, 'version_conflict')
  })
  it('M03.A07 smoke: merges answers into the stored qualification', async () => {
    const l = await h.ok('M03.A07', { leadId: L, answers: { timeline: 'Q2', seats: 40, decisionMaker: true } })
    expect(l.qualification).toEqual({ budget: 'approved', timeline: 'Q2', seats: 40, decisionMaker: true })
    expect(JSON.parse(h.repos().leads.getOrThrow(L).qualificationJson)).toMatchObject({ seats: 40 })
  })
  it('M03.A07 invalid: empty answers, nested values, converted lead, stale version', async () => {
    await h.invalid('M03.A07', { leadId: L, answers: {} }, 'answers')
    await h.invalid('M03.A07', { leadId: L, answers: { a: { b: 1 } } }, 'answers.a')
    await h.reason('M03.A07', { leadId: F.convertedLead, answers: { a: 1 } }, 'invalid_state')
    await h.reason('M03.A07', { leadId: L, answers: { a: 1 }, expectedVersion: 4 }, 'version_conflict')
  })
  it('M03.A08 smoke: updates the score', async () => {
    expect((await h.ok('M03.A08', { leadId: L, score: 88 })).score).toBe(88)
    expect(h.repos().leads.getOrThrow(L).score).toBe(88)
  })
  it('M03.A08 invalid: range, stale version', async () => {
    await h.invalid('M03.A08', { leadId: L, score: 101 }, 'score')
    await h.invalid('M03.A08', { leadId: L, score: -1 }, 'score')
    await h.reason('M03.A08', { leadId: L, score: 5, expectedVersion: 9 }, 'version_conflict')
    expect(h.repos().leads.getOrThrow(L).score).toBe(72)
  })
  it('M03.A09 smoke: disqualifies with a reason', async () => {
    const l = await h.ok('M03.A09', { leadId: NEW, reason: 'Outside our region' })
    expect(l).toMatchObject({ status: 'unqualified', disqualifiedReason: 'Outside our region' })
    expect(h.repos().leads.getOrThrow(NEW).status).toBe('unqualified')
    expect(events(NEW)).toContain('lead.disqualified')
  })
  it('M03.A09 invalid: reason required, already unqualified, converted, stale version', async () => {
    await h.invalid('M03.A09', { leadId: NEW }, 'reason')
    await h.reason('M03.A09', { leadId: F.unqualifiedLead, reason: 'x' }, 'invalid_state')
    await h.reason('M03.A09', { leadId: F.convertedLead, reason: 'x' }, 'invalid_state')
    await h.reason('M03.A09', { leadId: NEW, reason: 'x', expectedVersion: 4 }, 'version_conflict')
  })
  it('M03.A10 smoke: converts into an opportunity linked to contact and company', async () => {
    const r = await h.ok('M03.A10', { leadId: L, valueCents: 500_000 })
    expect(r).toMatchObject({ pipelineId: F.defaultPipeline, stageId: 'stage-prospecting' })
    const lead = h.repos().leads.getOrThrow(L)
    expect(lead).toMatchObject({ status: 'converted', convertedOpportunityId: r.opportunityId })
    const opp = await h.ok('M04.A02', { opportunityId: r.opportunityId })
    expect(opp).toMatchObject({ contactId: 'contact-sarah-chen', companyId: 'co-acme', leadId: L, ownerId: 'u-rep-ana', status: 'open', valueCents: 500_000, name: 'Acme Corp opportunity' })
    expect(events(r.opportunityId)).toContain('opportunity.created')
    expect(events(L)).toContain('lead.converted')
  })
  it('M03.A10 invalid: second conversion adds no row; new, unqualified lead and bad stage are refused atomically', async () => {
    await h.invalid('M03.A10', { leadId: L, valueCents: -1 }, 'valueCents')
    const before = h.repos().opportunities.count()
    await h.ok('M03.A10', { leadId: L })
    await h.reason('M03.A10', { leadId: L }, 'invalid_state')
    expect(h.repos().opportunities.count()).toBe(before + 1)
    await h.reason('M03.A10', { leadId: NEW }, 'invalid_state')
    await h.reason('M03.A10', { leadId: F.unqualifiedLead }, 'invalid_state')
    await h.reason('M03.A10', { leadId: CONTACTED, stageId: 'nope' }, 'invalid_reference')
    await h.reason('M03.A10', { leadId: CONTACTED, pipelineId: F.legacyPipeline }, 'invalid_state')
    expect(h.repos().leads.getOrThrow(CONTACTED).status).toBe('contacted')
    expect(h.repos().opportunities.count()).toBe(before + 1)
    await h.reason('M03.A10', { leadId: CONTACTED, expectedVersion: 99 }, 'version_conflict')
    expect(h.repos().opportunities.count()).toBe(before + 1)
  })
  it('M03.A10 smoke: a contacted lead without company converts to a contact-only opportunity at a chosen stage', async () => {
    const r = await h.ok('M03.A10', { leadId: CONTACTED, stageId: 'stage-proposal', name: 'Dana deal' })
    const opp = h.repos().opportunities.getOrThrow(r.opportunityId)
    expect(opp).toMatchObject({ name: 'Dana deal', stageId: 'stage-proposal', companyId: 'co-acme', contactId: 'contact-dup-whitfield-a' })
  })
  it('M03 scenario: create -> score -> qualify -> convert -> move stage -> won -> reopen', async () => {
    const lead = await h.ok('M03.A01', { contactId: 'contact-unique-omar', source: 'web' })
    await h.ok('M03.A08', { leadId: lead.id, score: 60 })
    await h.ok('M03.A04', { leadId: lead.id, status: 'qualified' })
    const conv = await h.ok('M03.A10', { leadId: lead.id })
    await h.ok('M04.A05', { opportunityId: conv.opportunityId, stageId: 'stage-negotiation' })
    const won = await h.ok('M04.A08', { opportunityId: conv.opportunityId })
    expect(won.status).toBe('won')
    const reopened = await h.ok('M04.A10', { opportunityId: conv.opportunityId })
    expect(reopened).toMatchObject({ status: 'open', stageId: 'stage-negotiation' })
    expect(h.repos().leads.getOrThrow(lead.id)).toMatchObject({ status: 'converted', score: 60 })
  })
  it('M03 effects: convert is destructive, reads are read-only', async () => {
    const reg = (await import('../../src/catalog/M03-leads.js')).default
    const fx = Object.fromEntries(reg.actions.map((a) => [a.id, a.effects.join()]))
    expect(fx['M03.A10']).toBe('destructive')
    expect(fx['M03.A02']).toBe('read')
    expect(fx['M03.A03']).toBe('read')
  })
})

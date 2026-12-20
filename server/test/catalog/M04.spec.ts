import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => { h = await catalogHarness() })
afterEach(() => h.close())

const OPP = 'opp-chen-acme'
const events = (id: string): string[] => h.repos().activityEvents.list({ where: { entityId: id }, orderBy: 'occurredAt' }).map((e) => e.kind)

describe('M04 opportunities', () => {
  it('M04.A01 smoke: creates in the default pipeline first stage and logs activity', async () => {
    const o = await h.ok('M04.A01', { name: 'New deal', contactId: 'contact-unique-omar', valueCents: 123_400, ownerId: 'u-rep-ana' })
    expect(o).toMatchObject({ pipelineId: F.defaultPipeline, stageId: 'stage-prospecting', status: 'open', valueCents: 123_400, currency: 'USD', companyId: null })
    expect(h.repos().opportunities.getOrThrow(o.id)).toMatchObject({ name: 'New deal', ownerId: 'u-rep-ana' })
    expect(events(o.id)).toEqual(['opportunity.created'])
  })
  it('M04.A01 invalid: needs contact or company; bad money; unknown references', async () => {
    await h.invalid('M04.A01', { name: 'X' }, 'contactId')
    await h.invalid('M04.A01', { name: 'X', contactId: 'contact-sarah-chen', valueCents: -1 }, 'valueCents')
    await h.invalid('M04.A01', { name: 'X', contactId: 'contact-sarah-chen', currency: 'usd' }, 'currency')
    await h.reason('M04.A01', { name: 'X', contactId: 'nope' }, 'invalid_reference')
    await h.reason('M04.A01', { name: 'X', companyId: 'co-acme', ownerId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M04.A01', { name: 'X', companyId: 'co-acme', stageId: 'nope' }, 'invalid_reference')
    await h.reason('M04.A01', { name: 'X', companyId: 'co-acme', pipelineId: F.defaultPipeline, stageId: 'stage-legacy-1' }, 'invalid_state')
    await h.reason('M04.A01', { name: 'X', companyId: 'co-acme', pipelineId: F.legacyPipeline }, 'invalid_state')
    await h.reason('M04.A01', { name: 'X', contactId: 'contact-sarah-chen' }, 'invalid_reference', h.otherWorkspace())
  })
  it('M04.A02 smoke: returns a seeded opportunity', async () => {
    expect(await h.ok('M04.A02', { opportunityId: OPP })).toMatchObject({ name: 'Acme platform rollout', stageId: 'stage-prospecting', valueCents: 1_200_000, status: 'open', leadId: 'lead-sarah-chen' })
  })
  it('M04.A02 invalid: bad id, unknown, other workspace', async () => {
    await h.invalid('M04.A02', {}, 'opportunityId')
    await h.reason('M04.A02', { opportunityId: 'nope' }, 'not_found')
    await h.reason('M04.A02', { opportunityId: OPP }, 'not_found', h.otherWorkspace())
  })
  it('M04.A03 smoke: filters by status and value, and empty results are not errors', async () => {
    const open = await h.ok('M04.A03', { status: 'open', minValueCents: 500_001 })
    expect(open.items.map((o: { id: string }) => o.id).sort()).toEqual(['opp-chen-acme', 'opp-initech-renewal', 'opp-okafor-northwind'])
    expect((await h.ok('M04.A03', { status: 'won' })).items.map((o: { id: string }) => o.id)).toEqual([F.wonOpportunity])
    expect((await h.ok('M04.A03', { query: 'globex' })).total).toBe(4)
    expect((await h.ok('M04.A03', { companyId: 'co-acme' })).items).toHaveLength(1)
    expect(await h.ok('M04.A03', { query: 'zzz-none' })).toMatchObject({ items: [], total: 0, nextOffset: null })
    const p1 = await h.ok('M04.A03', { limit: 2 })
    expect(p1.nextOffset).toBe(2)
    expect((await h.ok('M04.A03', {}, h.otherWorkspace())).total).toBe(0)
  })
  it('M04.A03 invalid: bad status and limit', async () => {
    await h.invalid('M04.A03', { status: 'maybe' }, 'status')
    await h.invalid('M04.A03', { limit: 0 }, 'limit')
  })
  it('M04.A04 smoke: updates value and currency', async () => {
    const o = await h.ok('M04.A04', { opportunityId: OPP, valueCents: 99_000, currency: 'EUR' })
    expect(o).toMatchObject({ valueCents: 99_000, currency: 'EUR', version: 2 })
    expect(h.repos().opportunities.getOrThrow(OPP).valueCents).toBe(99_000)
    expect(events(OPP)).toContain('opportunity.value_changed')
  })
  it('M04.A04 invalid: negative and fractional values; stale version', async () => {
    await h.invalid('M04.A04', { opportunityId: OPP, valueCents: -5 }, 'valueCents')
    await h.invalid('M04.A04', { opportunityId: OPP, valueCents: 1.5 }, 'valueCents')
    await h.reason('M04.A04', { opportunityId: OPP, valueCents: 5, expectedVersion: 4 }, 'version_conflict')
    expect(h.repos().opportunities.getOrThrow(OPP).valueCents).toBe(1_200_000)
  })
  it('M04.A05 smoke: moves within the pipeline', async () => {
    const o = await h.ok('M04.A05', { opportunityId: OPP, stageId: 'stage-proposal' })
    expect(o.stageId).toBe('stage-proposal')
    expect(h.repos().opportunities.getOrThrow(OPP).stageId).toBe('stage-proposal')
    expect(events(OPP)).toContain('opportunity.stage_changed')
    expect((await h.ok('M04.A05', { opportunityId: OPP, stageId: 'stage-proposal' })).version).toBe(o.version)
  })
  it('M04.A05 invalid: other pipeline, closed opportunity, unknown stage, stale version', async () => {
    await h.invalid('M04.A05', { opportunityId: OPP }, 'stageId')
    await h.reason('M04.A05', { opportunityId: OPP, stageId: 'stage-legacy-1' }, 'invalid_state')
    await h.reason('M04.A05', { opportunityId: F.wonOpportunity, stageId: 'stage-proposal' }, 'invalid_state')
    await h.reason('M04.A05', { opportunityId: OPP, stageId: 'nope' }, 'not_found')
    await h.reason('M04.A05', { opportunityId: OPP, stageId: 'stage-proposal', expectedVersion: 7 }, 'version_conflict')
    expect(h.repos().opportunities.getOrThrow(OPP).stageId).toBe('stage-prospecting')
  })
  it('M04.A06 smoke: assigns and clears the owner', async () => {
    expect((await h.ok('M04.A06', { opportunityId: OPP, ownerId: 'u-rep-eli' })).ownerId).toBe('u-rep-eli')
    expect(h.repos().opportunities.getOrThrow(OPP).ownerId).toBe('u-rep-eli')
    expect((await h.ok('M04.A06', { opportunityId: OPP, ownerId: null })).ownerId).toBeNull()
  })
  it('M04.A06 invalid: unknown or inactive user, stale version', async () => {
    await h.invalid('M04.A06', { opportunityId: OPP }, 'ownerId')
    await h.reason('M04.A06', { opportunityId: OPP, ownerId: 'u-nobody' }, 'invalid_reference')
    await h.reason('M04.A06', { opportunityId: OPP, ownerId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M04.A06', { opportunityId: OPP, ownerId: 'u-rep-eli', expectedVersion: 3 }, 'version_conflict')
  })
  it('M04.A07 smoke: sets and clears the expected close date', async () => {
    expect((await h.ok('M04.A07', { opportunityId: OPP, expectedClose: '2026-06-30' })).expectedClose).toBe('2026-06-30')
    expect(h.repos().opportunities.getOrThrow(OPP).expectedClose).toBe('2026-06-30')
    expect((await h.ok('M04.A07', { opportunityId: OPP, expectedClose: null })).expectedClose).toBeNull()
  })
  it('M04.A07 invalid: malformed and impossible dates, stale version', async () => {
    await h.invalid('M04.A07', { opportunityId: OPP, expectedClose: '30/06/2026' }, 'expectedClose')
    await h.invalid('M04.A07', { opportunityId: OPP, expectedClose: '2026-02-30' }, 'expectedClose')
    await h.reason('M04.A07', { opportunityId: OPP, expectedClose: '2026-06-30', expectedVersion: 2 }, 'version_conflict')
  })
  it('M04.A08 smoke: marks won with a close time', async () => {
    const o = await h.ok('M04.A08', { opportunityId: OPP })
    expect(o).toMatchObject({ status: 'won', closedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().opportunities.getOrThrow(OPP).status).toBe('won')
    expect(events(OPP)).toContain('opportunity.won')
  })
  it('M04.A08 invalid: already closed, stale version', async () => {
    await h.invalid('M04.A08', { opportunityId: OPP, expectedVersion: 0 }, 'expectedVersion')
    await h.reason('M04.A08', { opportunityId: F.wonOpportunity }, 'invalid_state')
    await h.reason('M04.A08', { opportunityId: OPP, expectedVersion: 9 }, 'version_conflict')
  })
  it('M04.A09 smoke: marks lost with a reason', async () => {
    const o = await h.ok('M04.A09', { opportunityId: OPP, lostReason: 'Budget cut' })
    expect(o).toMatchObject({ status: 'lost', lostReason: 'Budget cut' })
    expect(h.repos().opportunities.getOrThrow(OPP)).toMatchObject({ status: 'lost', lostReason: 'Budget cut' })
  })
  it('M04.A09 invalid: reason required, already closed, stale version', async () => {
    await h.invalid('M04.A09', { opportunityId: OPP }, 'lostReason')
    await h.invalid('M04.A09', { opportunityId: OPP, lostReason: '  ' }, 'lostReason')
    await h.reason('M04.A09', { opportunityId: F.lostOpportunity, lostReason: 'x' }, 'invalid_state')
    await h.reason('M04.A09', { opportunityId: OPP, lostReason: 'x', expectedVersion: 5 }, 'version_conflict')
  })
  it('M04.A10 smoke: reopens a lost opportunity and clears close data', async () => {
    const o = await h.ok('M04.A10', { opportunityId: F.lostOpportunity })
    expect(o).toMatchObject({ status: 'open', lostReason: null, closedAt: null, stageId: 'stage-qualified' })
    expect(h.repos().opportunities.getOrThrow(F.lostOpportunity).status).toBe('open')
  })
  it('M04.A10 invalid: only closed opportunities can reopen; stale version', async () => {
    await h.invalid('M04.A10', {}, 'opportunityId')
    await h.reason('M04.A10', { opportunityId: OPP }, 'invalid_state')
    await h.reason('M04.A10', { opportunityId: F.wonOpportunity, expectedVersion: 8 }, 'version_conflict')
  })
  it('M04 cross-module: stage removal is blocked while an opportunity uses the stage', async () => {
    await h.reason('M05.A09', { stageId: 'stage-prospecting' }, 'invalid_state')
    await h.ok('M04.A05', { opportunityId: 'opp-omar-small', stageId: 'stage-qualified' })
    await h.ok('M04.A05', { opportunityId: OPP, stageId: 'stage-qualified' })
    await h.ok('M04.A05', { opportunityId: 'opp-dupco-a', stageId: 'stage-qualified' })
    await h.ok('M05.A09', { stageId: 'stage-prospecting' })
  })
})

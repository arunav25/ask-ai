import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOG_FIXTURE_IDS as F } from '../../src/storage/fixtures/catalog.js'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => { h = await catalogHarness() })
afterEach(() => h.close())

const positions = (pipelineId: string): string[] => h.repos().pipelineStages.list({ where: { pipelineId }, orderBy: 'position' }).map((s) => `${s.position}:${s.id}`)

describe('M05 pipelines', () => {
  it('M05.A01 smoke: creates a pipeline with ordered stages', async () => {
    const p = await h.ok('M05.A01', { name: 'Partners', stages: [{ name: 'Intro' }, { name: 'Deal', winProbability: 60 }] })
    expect(p.stages.map((s: { position: number; winProbability: number }) => [s.position, s.winProbability])).toEqual([[1, 0], [2, 60]])
    expect(h.repos().pipelines.get(p.id)).toMatchObject({ name: 'Partners', isDefault: false })
    expect(h.repos().pipelineStages.count({ pipelineId: p.id })).toBe(2)
  })
  it('M05.A01 invalid: needs stages and a bounded probability', async () => {
    await h.invalid('M05.A01', { name: 'X', stages: [] }, 'stages')
    await h.invalid('M05.A01', { name: 'X', stages: [{ name: 'A', winProbability: 101 }] }, 'stages.0.winProbability')
    await h.reason('M05.A01', { name: 'Sales pipeline', stages: [{ name: 'A' }] }, 'duplicate')
    await h.reason('M05.A01', { name: 'Y', stages: [{ name: 'A' }, { name: 'a' }] }, 'duplicate')
  })
  it('M05.A02 smoke: returns the seeded pipeline with ordered stages', async () => {
    const p = await h.ok('M05.A02', { pipelineId: F.defaultPipeline })
    expect(p).toMatchObject({ name: 'Sales pipeline', isDefault: true, archived: false })
    expect(p.stages.map((s: { id: string }) => s.id)).toEqual(F.stages)
  })
  it('M05.A02 invalid: id format, unknown and foreign-workspace ids', async () => {
    await h.invalid('M05.A02', { pipelineId: 'bad id!' }, 'pipelineId')
    await h.reason('M05.A02', { pipelineId: 'nope' }, 'not_found')
    await h.reason('M05.A02', { pipelineId: F.defaultPipeline }, 'not_found', h.otherWorkspace())
  })
  it('M05.A03 smoke: lists active pipelines and optionally archived ones', async () => {
    const a = await h.ok('M05.A03', {})
    expect(a.items.map((p: { id: string; stageCount: number }) => [p.id, p.stageCount])).toEqual([[F.defaultPipeline, 5]])
    const b = await h.ok('M05.A03', { includeArchived: true })
    expect(b.total).toBe(2)
    expect((await h.ok('M05.A03', { limit: 1, offset: 1, includeArchived: true })).nextOffset).toBeNull()
    expect((await h.ok('M05.A03', {}, h.otherWorkspace())).items).toEqual([])
  })
  it('M05.A03 invalid: limit is bounded', async () => {
    await h.invalid('M05.A03', { limit: 101 }, 'limit')
  })
  it('M05.A04 smoke: renames and bumps the version', async () => {
    const p = await h.ok('M05.A04', { pipelineId: F.defaultPipeline, name: 'Main funnel' })
    expect(p.version).toBe(2)
    expect(h.repos().pipelines.getOrThrow(F.defaultPipeline).name).toBe('Main funnel')
  })
  it('M05.A04 invalid: name required; stale version conflicts; duplicate name', async () => {
    await h.invalid('M05.A04', { pipelineId: F.defaultPipeline }, 'name')
    await h.reason('M05.A04', { pipelineId: F.defaultPipeline, name: 'Z', expectedVersion: 5 }, 'version_conflict')
    expect(h.repos().pipelines.getOrThrow(F.defaultPipeline).name).toBe('Sales pipeline')
    await h.reason('M05.A04', { pipelineId: F.defaultPipeline, name: 'Legacy pipeline' }, 'duplicate')
  })
  it('M05.A05 smoke: archives an idle pipeline', async () => {
    const p = await h.ok('M05.A01', { name: 'Temp', stages: [{ name: 'A' }] })
    await h.ok('M05.A05', { pipelineId: p.id })
    expect(h.repos().pipelines.getOrThrow(p.id).archived).toBe(true)
  })
  it('M05.A05 invalid: refuses default, archived and busy pipelines', async () => {
    await h.invalid('M05.A05', {}, 'pipelineId')
    await h.reason('M05.A05', { pipelineId: F.defaultPipeline }, 'invalid_state')
    await h.reason('M05.A05', { pipelineId: F.legacyPipeline }, 'invalid_state')
    const p = await h.ok('M05.A01', { name: 'Busy', stages: [{ name: 'A' }] })
    await h.ok('M04.A01', { name: 'Deal', contactId: 'contact-sarah-chen', stageId: p.stages[0].id })
    await h.reason('M05.A05', { pipelineId: p.id }, 'invalid_state')
    expect(h.repos().pipelines.getOrThrow(p.id).archived).toBe(false)
  })
  it('M05.A06 smoke: appends and inserts at a position with contiguous order', async () => {
    const p = await h.ok('M05.A06', { pipelineId: F.defaultPipeline, name: 'Onboarding' })
    expect(p.stages.at(-1)).toMatchObject({ name: 'Onboarding', position: 6 })
    const q = await h.ok('M05.A06', { pipelineId: F.defaultPipeline, name: 'Discovery', position: 1, winProbability: 5 })
    expect(q.stages.map((s: { position: number }) => s.position)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(q.stages[0].name).toBe('Discovery')
    expect(positions(F.defaultPipeline)[0]).toMatch(/^1:/)
  })
  it('M05.A06 invalid: position and probability bounds; archived pipeline; duplicate stage name', async () => {
    await h.invalid('M05.A06', { pipelineId: F.defaultPipeline, name: 'X', position: 0 }, 'position')
    await h.reason('M05.A06', { pipelineId: F.defaultPipeline, name: 'X', position: 9 }, 'invalid_input')
    await h.reason('M05.A06', { pipelineId: F.legacyPipeline, name: 'X' }, 'invalid_state')
    await h.reason('M05.A06', { pipelineId: F.defaultPipeline, name: 'Proposal' }, 'duplicate')
    await h.reason('M05.A06', { pipelineId: 'nope', name: 'X' }, 'not_found')
    expect(h.repos().pipelineStages.count({ pipelineId: F.defaultPipeline })).toBe(5)
  })
  it('M05.A07 smoke: renames a stage', async () => {
    const s = await h.ok('M05.A07', { stageId: 'stage-proposal', name: 'Quote' })
    expect(s.name).toBe('Quote')
    expect(h.repos().pipelineStages.getOrThrow('stage-proposal').name).toBe('Quote')
  })
  it('M05.A07 invalid: name required, unknown stage, stale version', async () => {
    await h.invalid('M05.A07', { stageId: 'stage-proposal', name: '' }, 'name')
    await h.reason('M05.A07', { stageId: 'nope', name: 'X' }, 'not_found')
    await h.reason('M05.A07', { stageId: 'stage-proposal', name: 'X', expectedVersion: 9 }, 'version_conflict')
  })
  it('M05.A08 smoke: reorders stages', async () => {
    const order = [...F.stages].reverse()
    const p = await h.ok('M05.A08', { pipelineId: F.defaultPipeline, stageIds: order })
    expect(p.stages.map((s: { id: string }) => s.id)).toEqual(order)
    expect(positions(F.defaultPipeline).map((x) => x.split(':')[1])).toEqual(order)
  })
  it('M05.A08 invalid: must be exactly the current stage ids', async () => {
    await h.invalid('M05.A08', { pipelineId: F.defaultPipeline, stageIds: [] }, 'stageIds')
    await h.reason('M05.A08', { pipelineId: F.defaultPipeline, stageIds: F.stages.slice(1) }, 'invalid_input')
    await h.reason('M05.A08', { pipelineId: F.defaultPipeline, stageIds: [...F.stages.slice(1), 'stage-legacy-1'] }, 'invalid_input')
    await h.reason('M05.A08', { pipelineId: F.defaultPipeline, stageIds: [...F.stages.slice(1), F.stages[1]] }, 'invalid_input')
    expect(positions(F.defaultPipeline).map((x) => x.split(':')[1])).toEqual(F.stages)
  })
  it('M05.A09 smoke: removes an empty stage and closes the gap', async () => {
    const p = await h.ok('M05.A06', { pipelineId: F.defaultPipeline, name: 'Extra', position: 2 })
    const extra = p.stages[1].id
    const r = await h.ok('M05.A09', { stageId: extra })
    expect(r).toMatchObject({ removedStageId: extra, remaining: 5 })
    expect(h.repos().pipelineStages.get(extra)).toBeUndefined()
    expect(positions(F.defaultPipeline).map((x) => x.split(':')[0])).toEqual(['1', '2', '3', '4', '5'])
    expect(positions(F.defaultPipeline).map((x) => x.split(':')[1])).toEqual(F.stages)
  })
  it('M05.A09 invalid: refuses used stages, last stage, unknown ids', async () => {
    await h.invalid('M05.A09', { stageId: '' }, 'stageId')
    await h.reason('M05.A09', { stageId: 'stage-prospecting' }, 'invalid_state')
    expect(h.repos().pipelineStages.get('stage-prospecting')).toBeDefined()
    await h.reason('M05.A09', { stageId: 'nope' }, 'not_found')
    const p = await h.ok('M05.A01', { name: 'One', stages: [{ name: 'Only' }] })
    await h.reason('M05.A09', { stageId: p.stages[0].id }, 'invalid_state')
  })
  it('M05.A10 smoke: sets win probability', async () => {
    const s = await h.ok('M05.A10', { stageId: 'stage-proposal', winProbability: 55 })
    expect(s.winProbability).toBe(55)
    expect(h.repos().pipelineStages.getOrThrow('stage-proposal').winProbability).toBe(55)
  })
  it('M05.A10 invalid: range, stale version, other workspace', async () => {
    await h.invalid('M05.A10', { stageId: 'stage-proposal', winProbability: 120 }, 'winProbability')
    await h.invalid('M05.A10', { stageId: 'stage-proposal', winProbability: 1.5 }, 'winProbability')
    await h.reason('M05.A10', { stageId: 'stage-proposal', winProbability: 5, expectedVersion: 3 }, 'version_conflict')
    expect(h.repos().pipelineStages.getOrThrow('stage-proposal').winProbability).toBe(50)
    await h.reason('M05.A10', { stageId: 'stage-proposal', winProbability: 5 }, 'not_found', h.otherWorkspace())
  })
})

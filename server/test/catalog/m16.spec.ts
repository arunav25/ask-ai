import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M16 Workflows', () => {
  const h = useHarness()
  const c = coverage('M16', h)
  const create = (name: string) => h.ok('M16.A01', { name })
  const addWait = (workflowId: string) => h.ok('M16.A04', { workflowId, type: 'wait', config: { hours: 2 } })

  c.smoke('M16.A01', 'creates a draft workflow visible through a second read', async () => {
    const w = await create('Onboarding')
    expect(w.status).toBe('draft')
    expect((await h.ok('M16.A02', { workflowId: w.id })).name).toBe('Onboarding')
  })
  c.invalid('M16.A01', 'empty name', { name: '' }, 'name')
  it('M16.A01 rejects a duplicate name with conflict', async () => {
    await create('Dup')
    expect(reason(await h.fail('M16.A01', { name: 'Dup' }))).toBe('conflict')
  })

  c.smoke('M16.A02', 'returns the seeded workflow with ordered steps', async () => {
    const w = await h.ok('M16.A02', { workflowId: 'wf-lead-nurture' })
    expect(w.status).toBe('published')
    expect(w.steps.map((s: { position: number }) => s.position)).toEqual([1, 2, 3, 4, 5])
    expect(w.steps[0]).toMatchObject({ type: 'send_email', config: { templateId: 'tpl-welcome' } })
  })
  c.invalid('M16.A02', 'missing id', {}, 'workflowId')
  it('M16.A02 unknown and other-workspace ids give not_found', async () => {
    const e = await h.fail('M16.A02', { workflowId: 'nope' })
    expect(reason(e)).toBe('not_found')
    const other = await h.run('M16.A02', { workflowId: 'wf-lead-nurture' }, h.otherWorkspace())
    expect(other.ok).toBe(false)
    if (!other.ok) expect(other.error.reason).toBe('not_found')
  })

  c.smoke('M16.A03', 'filters by status and returns an envelope', async () => {
    const all = await h.ok('M16.A03', {})
    expect(all.total).toBe(3)
    const published = await h.ok('M16.A03', { status: 'published' })
    expect(published.items.map((w: { id: string }) => w.id)).toEqual(['wf-lead-nurture'])
    expect((await h.ok('M16.A03', { nameContains: 'zzz' })).items).toEqual([])
  })
  c.invalid('M16.A03', 'limit above the cap', { limit: 1000 }, 'limit')

  c.smoke('M16.A04', 'inserts a step at a position and re-sequences', async () => {
    const w = await create('Steps')
    await addWait(w.id)
    await h.ok('M16.A04', { workflowId: w.id, type: 'add_tag', config: { tag: 'vip' }, position: 1 })
    const def = await h.ok('M16.A02', { workflowId: w.id })
    expect(def.steps.map((s: { type: string; position: number }) => [s.position, s.type])).toEqual([[1, 'add_tag'], [2, 'wait']])
  })
  c.invalid('M16.A04', 'unknown step type', { workflowId: 'x', type: 'teleport', config: {} }, 'type')
  it('M16.A04 rejects a config that does not fit the type, and a published workflow', async () => {
    const w = await create('Bad')
    const e = await h.fail('M16.A04', { workflowId: w.id, type: 'wait', config: { hours: 0 } })
    expect(reason(e)).toBe('validation_failed')
    expect(reason(await h.fail('M16.A04', { workflowId: 'wf-lead-nurture', type: 'wait', config: { hours: 1 } }))).toBe('invalid_state')
    expect(reason(await h.fail('M16.A04', { workflowId: 'nope', type: 'wait', config: { hours: 1 } }))).toBe('not_found')
  })

  c.smoke('M16.A05', 'updates a step config and bumps its version', async () => {
    const w = await create('Upd')
    const s = await addWait(w.id)
    const u = await h.ok('M16.A05', { workflowId: w.id, stepId: s.id, expectedVersion: s.version, config: { hours: 5 } })
    expect(u.version).toBe(s.version + 1)
    expect((await h.ok('M16.A02', { workflowId: w.id })).steps[0].config).toEqual({ hours: 5 })
  })
  c.invalid('M16.A05', 'neither type nor config', { workflowId: 'a', stepId: 'b', expectedVersion: 1 }, 'config')
  it('M16.A05 stale version is a version_conflict and changes nothing', async () => {
    const w = await create('Conc')
    const s = await addWait(w.id)
    await h.ok('M16.A05', { workflowId: w.id, stepId: s.id, expectedVersion: 1, config: { hours: 3 } })
    const e = await h.fail('M16.A05', { workflowId: w.id, stepId: s.id, expectedVersion: 1, config: { hours: 9 } })
    expect(reason(e)).toBe('version_conflict')
    expect((await h.ok('M16.A02', { workflowId: w.id })).steps[0].config).toEqual({ hours: 3 })
  })
  it('M16.A05 a step of another workflow is not found', async () => {
    const w = await create('Other')
    expect(reason(await h.fail('M16.A05', { workflowId: w.id, stepId: 'wstep-nurture-1', expectedVersion: 1, config: { hours: 3 } }))).toBe('not_found')
  })

  c.smoke('M16.A06', 'removes a step and closes the gap', async () => {
    const w = await create('Rem')
    const a = await addWait(w.id)
    const b = await h.ok('M16.A04', { workflowId: w.id, type: 'add_tag', config: { tag: 't' } })
    const r = await h.ok('M16.A06', { workflowId: w.id, stepId: a.id, expectedVersion: a.version })
    expect(r).toEqual({ removed: a.id, remainingSteps: 1 })
    const def = await h.ok('M16.A02', { workflowId: w.id })
    expect(def.steps).toMatchObject([{ id: b.id, position: 1 }])
  })
  c.invalid('M16.A06', 'missing expectedVersion', { workflowId: 'a', stepId: 'b' }, 'expectedVersion')
  it('M16.A06 is destructive and rejects stale versions and published workflows', async () => {
    expect(h.registry.get('M16.A06')?.summary.effects).toEqual(['destructive'])
    const w = await create('Rem2')
    const a = await addWait(w.id)
    expect(reason(await h.fail('M16.A06', { workflowId: w.id, stepId: a.id, expectedVersion: 7 }))).toBe('version_conflict')
    expect(reason(await h.fail('M16.A06', { workflowId: 'wf-lead-nurture', stepId: 'wstep-nurture-1', expectedVersion: 1 }))).toBe('invalid_state')
    expect((await h.ok('M16.A02', { workflowId: w.id })).steps).toHaveLength(1)
  })

  c.smoke('M16.A07', 'reports the seeded problems and a clean workflow', async () => {
    expect(await h.ok('M16.A07', { workflowId: 'wf-lead-nurture' })).toEqual({ valid: true, issues: [] })
    const bad = await h.ok('M16.A07', { workflowId: 'wf-draft-invalid' })
    expect(bad.valid).toBe(false)
    expect(bad.issues.map((i: { code: string }) => i.code).sort()).toEqual(['bad_template_ref', 'missing_config'])
    const empty = await create('Empty')
    expect((await h.ok('M16.A07', { workflowId: empty.id })).issues[0].code).toBe('no_steps')
  })
  c.invalid('M16.A07', 'missing id', {}, 'workflowId')
  it('M16.A07 flags backward and out-of-range jumps and reads a template (cross-module)', async () => {
    const w = await create('Jumps')
    await h.ok('M16.A04', { workflowId: w.id, type: 'branch', config: { field: 'status', op: 'eq', value: 'x', gotoPosition: 1 } })
    await h.ok('M16.A04', { workflowId: w.id, type: 'branch', config: { field: 'status', op: 'eq', value: 'x', gotoPosition: 9 } })
    const codes = (await h.ok('M16.A07', { workflowId: w.id })).issues.map((i: { code: string }) => i.code)
    expect(codes).toEqual(['backward_jump', 'bad_goto'])
  })

  c.smoke('M16.A08', 'publishes a valid draft', async () => {
    const w = await create('Pub')
    await h.ok('M16.A04', { workflowId: w.id, type: 'send_email', config: { templateId: 'tpl-welcome' } })
    const p = await h.ok('M16.A08', { workflowId: w.id })
    expect(p.status).toBe('published')
    expect((await h.ok('M16.A03', { status: 'published' })).items.map((x: { id: string }) => x.id)).toContain(w.id)
  })
  c.invalid('M16.A08', 'zero expectedVersion', { workflowId: 'a', expectedVersion: 0 }, 'expectedVersion')
  it('M16.A08 refuses invalid, already published and stale; declares external effect', async () => {
    expect(h.registry.get('M16.A08')?.summary.effects).toEqual(expect.arrayContaining(['write', 'external']))
    const e = await h.fail('M16.A08', { workflowId: 'wf-draft-invalid' })
    expect(reason(e)).toBe('precondition_failed')
    expect((await h.run('M16.A08', { workflowId: 'wf-draft-invalid' })).ok).toBe(false)
    expect(reason(await h.fail('M16.A08', { workflowId: 'wf-lead-nurture' }))).toBe('invalid_state')
    const w = await create('Stale')
    await addWait(w.id)
    expect(reason(await h.fail('M16.A08', { workflowId: w.id, expectedVersion: 9 }))).toBe('version_conflict')
    expect((await h.ok('M16.A02', { workflowId: 'wf-draft-invalid' })).status).toBe('draft')
  })

  c.smoke('M16.A09', 'pauses a published workflow and reports enabled triggers', async () => {
    const p = await h.ok('M16.A09', { workflowId: 'wf-lead-nurture' })
    expect(p).toMatchObject({ status: 'paused', enabledTriggers: 1 })
    expect((await h.ok('M16.A02', { workflowId: 'wf-lead-nurture' })).status).toBe('paused')
  })
  c.invalid('M16.A09', 'missing id', {}, 'workflowId')
  it('M16.A09 only pauses published workflows', async () => {
    expect(reason(await h.fail('M16.A09', { workflowId: 'wf-draft-invalid' }))).toBe('invalid_state')
  })

  c.smoke('M16.A10', 'lists runs newest first with filters; empty history is an empty list', async () => {
    const all = await h.ok('M16.A10', { workflowId: 'wf-lead-nurture' })
    expect(all.total).toBe(3)
    expect(all.items[0].id).toBe('wexec-3')
    expect((await h.ok('M16.A10', { workflowId: 'wf-lead-nurture', status: 'failed' })).items[0].error).toContain('Template')
    expect((await h.ok('M16.A10', { workflowId: 'wf-paused' })).items).toEqual([])
    expect((await h.ok('M16.A10', { workflowId: 'wf-lead-nurture', from: '2026-01-03T00:00:00.000Z' })).total).toBe(2)
  })
  c.invalid('M16.A10', 'bad timestamp', { workflowId: 'a', from: 'yesterday' }, 'from')
  it('M16.A10 unknown workflow is not_found, not an empty list', async () => {
    expect(reason(await h.fail('M16.A10', { workflowId: 'nope' }))).toBe('not_found')
  })

  c.complete()
})

import { beforeEach, describe, expect, it } from 'vitest'
import { guardInvalidCoverage, plainHarness, type PlainHarness } from './harness.js'

let h: PlainHarness
beforeEach(() => {
  h = plainHarness()
})
const stepIds = (funnelId: string): string[] => h.db.all<{ id: string }>('SELECT id FROM funnel_steps WHERE funnel_id = ? ORDER BY position', funnelId).map((r) => r.id)

describe('M36 funnels', () => {
  it('M36.A01 creates a draft funnel for a website', async () => {
    const out = await h.ok('M36.A01', { name: 'New funnel', websiteId: 'site-main' })
    expect(h.row('SELECT status, website_id FROM funnels WHERE id = ?', out.id)).toEqual({ status: 'draft', website_id: 'site-main' })
  })
  it('M36.A01 rejects bad input and unknown websites', async () => {
    expect((await h.fail('M36.A01', { name: '' })).issues?.[0]?.path).toBe('name')
    expect((await h.fail('M36.A01', { name: 'x', websiteId: 'nope' })).reason).toBe('not_found')
  })

  it('M36.A02 returns ordered steps joined to landing pages', async () => {
    const out = await h.ok('M36.A02', { funnelId: 'fn-spring' })
    expect(out.steps.map((s: { id: string }) => s.id)).toEqual(['step-spring-1', 'step-spring-2'])
    expect(out.steps[0].landingPage).toMatchObject({ id: 'lp-spring-promo', title: 'Spring promo', status: 'published', formId: 'form-demo' })
    const webinar = await h.ok('M36.A02', { funnelId: 'fn-webinar' })
    expect(webinar.steps[1].landingPage).toBeNull()
  })
  it('M36.A02 reports not found', async () => {
    expect((await h.fail('M36.A02', { funnelId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A02', {})).issues?.[0]?.path).toBe('funnelId')
  })

  it('M36.A03 lists funnels with step counts and filters', async () => {
    const all = await h.ok('M36.A03', {})
    expect(all.total).toBe(3)
    expect(all.funnels.find((f: { id: string }) => f.id === 'fn-spring').stepCount).toBe(2)
    expect((await h.ok('M36.A03', { status: 'published' })).funnels).toHaveLength(1)
    expect(await h.ok('M36.A03', { websiteId: 'site-main' })).toEqual({ funnels: [], total: 0 })
  })
  it('M36.A03 rejects a bad status', async () => {
    expect((await h.fail('M36.A03', { status: 'archived' })).issues?.[0]?.path).toBe('status')
  })

  it('M36.A04 inserts a step and shifts the others', async () => {
    const out = await h.ok('M36.A04', { funnelId: 'fn-spring', name: 'Upsell', position: 2, landingPageId: 'lp-home' })
    expect(out.steps.map((s: { name: string }) => s.name)).toEqual(['Promo page', 'Upsell', 'Thank you'])
    expect(stepIds('fn-spring')).toHaveLength(3)
    expect(h.row('SELECT position FROM funnel_steps WHERE id = ?', 'step-spring-2')?.position).toBe(3)
  })
  it('M36.A04 rejects bad positions and unknown references', async () => {
    expect((await h.fail('M36.A04', { funnelId: 'fn-spring', name: 'x', position: 9 })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A04', { funnelId: 'fn-spring', name: 'x', position: 0 })).issues?.[0]?.path).toBe('position')
    expect((await h.fail('M36.A04', { funnelId: 'fn-spring', name: 'x', landingPageId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A04', { funnelId: 'nope', name: 'x' })).reason).toBe('not_found')
  })

  it('M36.A05 reorders steps', async () => {
    await h.ok('M36.A05', { funnelId: 'fn-spring', stepIds: ['step-spring-2', 'step-spring-1'] })
    expect(stepIds('fn-spring')).toEqual(['step-spring-2', 'step-spring-1'])
  })
  it('M36.A05 rejects incomplete, duplicated or foreign step lists', async () => {
    expect((await h.fail('M36.A05', { funnelId: 'fn-spring', stepIds: ['step-spring-1'] })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A05', { funnelId: 'fn-spring', stepIds: ['step-spring-1', 'step-spring-1'] })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A05', { funnelId: 'fn-spring', stepIds: ['step-spring-1', 'step-webinar-1'] })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A05', { funnelId: 'fn-spring', stepIds: [] })).code).toBe('input_invalid')
  })

  it('M36.A06 removes a step, its events and the goal pointing at it', async () => {
    const out = await h.ok('M36.A06', { funnelId: 'fn-spring', stepId: 'step-spring-2' })
    expect(out).toMatchObject({ removedEvents: 5, goalCleared: true })
    expect(stepIds('fn-spring')).toEqual(['step-spring-1'])
    expect(h.row('SELECT COUNT(*) AS n FROM funnel_events WHERE step_id = ?', 'step-spring-2')?.n).toBe(0)
    expect(h.row('SELECT goal_step_id, goal_kind FROM funnels WHERE id = ?', 'fn-spring')).toEqual({ goal_step_id: null, goal_kind: null })
  })
  it('M36.A06 renumbers and rejects foreign or unknown steps', async () => {
    await h.ok('M36.A06', { funnelId: 'fn-webinar', stepId: 'step-webinar-1' })
    expect(h.row('SELECT position FROM funnel_steps WHERE id = ?', 'step-webinar-2')?.position).toBe(1)
    expect((await h.fail('M36.A06', { funnelId: 'fn-spring', stepId: 'step-webinar-2' })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A06', { funnelId: 'fn-spring', stepId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A06', { funnelId: 'fn-spring' })).issues?.[0]?.path).toBe('stepId')
  })

  it('M36.A06 refuses to empty a published funnel', async () => {
    await h.ok('M36.A06', { funnelId: 'fn-spring', stepId: 'step-spring-2' })
    const err = await h.fail('M36.A06', { funnelId: 'fn-spring', stepId: 'step-spring-1' })
    expect(err.reason).toBe('invalid_state')
    expect(stepIds('fn-spring')).toEqual(['step-spring-1'])
  })

  it('M36.A07 links a landing page to a step and unlinks it', async () => {
    const out = await h.ok('M36.A07', { stepId: 'step-webinar-2', landingPageId: 'lp-thanks' })
    expect(out.landingPageTitle).toBe('Thank you')
    expect(h.row('SELECT landing_page_id FROM funnel_steps WHERE id = ?', 'step-webinar-2')?.landing_page_id).toBe('lp-thanks')
    await h.ok('M36.A07', { stepId: 'step-webinar-2', landingPageId: null })
    expect(h.row('SELECT landing_page_id FROM funnel_steps WHERE id = ?', 'step-webinar-2')?.landing_page_id).toBeNull()
  })
  it('M36.A07 rejects unknown ids, missing fields and stale versions', async () => {
    expect((await h.fail('M36.A07', { stepId: 'step-webinar-2', landingPageId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A07', { stepId: 'nope', landingPageId: 'lp-home' })).reason).toBe('not_found')
    expect((await h.fail('M36.A07', { stepId: 'step-webinar-2' })).issues?.[0]?.path).toBe('landingPageId')
    expect((await h.fail('M36.A07', { stepId: 'step-webinar-2', landingPageId: 'lp-home', expectedVersion: 7 })).reason).toBe('version_conflict')
  })

  it('M36.A08 sets a form goal when the step page has a form', async () => {
    await h.ok('M36.A08', { funnelId: 'fn-spring', kind: 'form_submitted', stepId: 'step-spring-1', valueCents: 1000 })
    expect(h.row('SELECT goal_kind, goal_step_id, goal_value_cents FROM funnels WHERE id = ?', 'fn-spring')).toEqual({ goal_kind: 'form_submitted', goal_step_id: 'step-spring-1', goal_value_cents: 1000 })
  })
  it('M36.A08 rejects a form goal without a form, foreign steps and a missing step', async () => {
    expect((await h.fail('M36.A08', { funnelId: 'fn-spring', kind: 'form_submitted', stepId: 'step-spring-2' })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A08', { funnelId: 'fn-spring', kind: 'step_reached', stepId: 'step-webinar-1' })).reason).toBe('invalid_input')
    expect((await h.fail('M36.A08', { funnelId: 'fn-spring', kind: 'step_reached' })).issues?.[0]?.path).toBe('stepId')
    expect((await h.fail('M36.A08', { funnelId: 'fn-spring', kind: 'step_reached', stepId: 'nope' })).reason).toBe('not_found')
    await h.ok('M36.A08', { funnelId: 'fn-spring', kind: 'purchase', valueCents: 5000 })
  })

  it('M36.A09 publishes a ready funnel (simulated)', async () => {
    await h.ok('M36.A04', { funnelId: 'fn-empty', name: 'Only', landingPageId: 'lp-home' })
    await h.ok('M36.A08', { funnelId: 'fn-empty', kind: 'purchase' })
    const out = await h.ok('M36.A09', { funnelId: 'fn-empty' })
    expect(out.status).toBe('published')
    expect(h.row('SELECT status FROM funnels WHERE id = ?', 'fn-empty')?.status).toBe('published')
  })
  it('M36.A09 lists problems for funnels that are not ready, including unpublished pages', async () => {
    expect((await h.fail('M36.A09', { funnelId: 'fn-empty' })).reason).toBe('not_publishable')
    expect((await h.fail('M36.A09', { funnelId: 'fn-webinar' })).message).toContain('links to unpublished page Webinar signup')
    expect((await h.fail('M36.A09', { funnelId: 'fn-spring' })).reason).toBe('already_published')
    expect((await h.fail('M36.A09', { funnelId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A09', {})).issues?.[0]?.path).toBe('funnelId')
  })

  it('M36.A10 computes per step and overall metrics from events', async () => {
    const out = await h.ok('M36.A10', { funnelId: 'fn-spring' })
    expect(out.steps[0]).toMatchObject({ visitors: 6, conversions: 0, conversionRate: 0 })
    expect(out.steps[1]).toMatchObject({ visitors: 3, conversions: 2, conversionRate: 0.6667 })
    expect(out.overall).toEqual({ visitors: 6, conversions: 2, conversionRate: 0.3333, valueCents: 50_000 })
  })
  it('M36.A10 returns zeros without events and rejects unknown funnels', async () => {
    expect((await h.ok('M36.A10', { funnelId: 'fn-webinar' })).overall).toEqual({ visitors: 0, conversions: 0, conversionRate: 0, valueCents: 0 })
    expect((await h.ok('M36.A10', { funnelId: 'fn-empty' })).steps).toEqual([])
    expect((await h.fail('M36.A10', { funnelId: 'nope' })).reason).toBe('not_found')
    expect((await h.fail('M36.A10', { funnelId: '' })).issues?.[0]?.path).toBe('funnelId')
  })
  guardInvalidCoverage('M36')
})

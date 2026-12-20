import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M36 funnels', () => {
  it('M36.A01 smoke creates a draft funnel', async () => {
    const f = await h.ok('M36.A01', { name: 'Trial funnel', description: 'Signup' })
    expect(f).toMatchObject({ status: 'draft', goalStepId: null, version: 1 })
    expect(h.repos().funnels.get(f.id)?.description).toBe('Signup')
  })
  it('M36.A01 invalid input and duplicate name', async () => {
    await h.invalid('M36.A01', { name: '' }, 'name')
    await h.invalid('M36.A01', { name: 'x', extra: 1 }, '')
    expect((await h.fail('M36.A01', { name: 'Webinar funnel' })).code).toBe('handler_error')
  })

  it('M36.A02 smoke joins each step to its landing page', async () => {
    const f = await h.ok('M36.A02', { funnelId: 'fun-webinar' })
    expect(f.steps.map((s: { id: string }) => s.id)).toEqual(['fs-web-1', 'fs-web-2', 'fs-web-3'])
    expect(f.steps[2].landingPage).toEqual({ id: 'lp-thanks', name: 'Thank you', status: 'draft' })
    expect(f.goalStepId).toBe('fs-web-3')
  })
  it('M36.A02 invalid input and unknown id', async () => {
    await h.invalid('M36.A02', {}, 'funnelId')
    await h.reason('M36.A02', { funnelId: 'nope' }, 'not_found')
  })

  it('M36.A03 smoke lists funnels with step counts', async () => {
    const r = await h.ok('M36.A03', { status: 'published' })
    expect(r.items).toMatchObject([{ id: 'fun-webinar', stepCount: 3 }])
    expect((await h.ok('M36.A03', {})).total).toBe(2)
    expect(await h.ok('M36.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
  })
  it('M36.A03 invalid paging', async () => {
    await h.invalid('M36.A03', { limit: 51 }, 'limit')
    await h.invalid('M36.A03', { status: 'live' }, 'status')
  })

  it('M36.A04 smoke inserts a step at a position and shifts the rest', async () => {
    const out = await h.ok('M36.A04', { funnelId: 'fun-draft', name: 'Intro', position: 1, expectedVersion: 1 })
    expect(out.steps.map((s: { name: string; position: number }) => [s.name, s.position])).toEqual([['Intro', 1], ['Offer', 2]])
    expect(h.repos().funnelSteps.get('fs-draft-1')?.position).toBe(2)
    expect(out.funnelVersion).toBe(2)
  })
  it('M36.A04 invalid position, unknown landing page, stale version', async () => {
    await h.invalid('M36.A04', { funnelId: 'fun-draft', name: '' }, 'name')
    await h.invalid('M36.A04', { funnelId: 'fun-draft', name: 'x', position: 0 }, 'position')
    await h.reason('M36.A04', { funnelId: 'fun-draft', name: 'x', position: 5 }, 'invalid_state')
    await h.reason('M36.A04', { funnelId: 'fun-draft', name: 'x', landingPageId: 'nope' }, 'not_found')
    await h.reason('M36.A04', { funnelId: 'fun-draft', name: 'x', expectedVersion: 7 }, 'version_conflict')
  })

  it('M36.A05 smoke reorders the steps', async () => {
    const out = await h.ok('M36.A05', { funnelId: 'fun-webinar', stepIds: ['fs-web-3', 'fs-web-1', 'fs-web-2'] })
    expect(out.steps.map((s: { id: string }) => s.id)).toEqual(['fs-web-3', 'fs-web-1', 'fs-web-2'])
    expect(h.repos().funnelSteps.list({ where: { funnelId: 'fun-webinar' }, orderBy: 'position' }).map((s) => s.id)).toEqual(['fs-web-3', 'fs-web-1', 'fs-web-2'])
  })
  it('M36.A05 invalid: partial, duplicate and foreign step lists', async () => {
    await h.invalid('M36.A05', { funnelId: 'fun-webinar', stepIds: [] }, 'stepIds')
    await h.reason('M36.A05', { funnelId: 'fun-webinar', stepIds: ['fs-web-1', 'fs-web-2'] }, 'invalid_state')
    await h.reason('M36.A05', { funnelId: 'fun-webinar', stepIds: ['fs-web-1', 'fs-web-1', 'fs-web-2'] }, 'invalid_state')
    await h.reason('M36.A05', { funnelId: 'fun-webinar', stepIds: ['fs-web-1', 'fs-web-2', 'fs-draft-1'] }, 'invalid_state')
  })

  it('M36.A06 smoke removes a step, its events and the goal, and closes the gap', async () => {
    const out = await h.ok('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-web-3' })
    expect(out).toMatchObject({ removedEvents: 2, goalCleared: true })
    expect(h.repos().funnelSteps.get('fs-web-3')).toBeUndefined()
    expect(h.repos().funnelEvents.count({ stepId: 'fs-web-3' })).toBe(0)
    expect(h.repos().funnels.get('fun-webinar')?.goalStepId).toBeNull()
    const mid = await h.ok('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-web-1' })
    expect(mid.steps.map((s: { id: string; position: number }) => [s.id, s.position])).toEqual([['fs-web-2', 1]])
  })
  it('M36.A06 invalid: step of another funnel, unknown step, last step of a published funnel', async () => {
    await h.invalid('M36.A06', { funnelId: 'fun-webinar' }, 'stepId')
    await h.reason('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-draft-1' }, 'invalid_state')
    await h.reason('M36.A06', { funnelId: 'fun-webinar', stepId: 'nope' }, 'not_found')
    await h.ok('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-web-1' })
    await h.ok('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-web-2' })
    await h.reason('M36.A06', { funnelId: 'fun-webinar', stepId: 'fs-web-3' }, 'invalid_state')
  })

  it('M36.A07 smoke links a landing page to a step', async () => {
    const out = await h.ok('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-draft-1', landingPageId: 'lp-webinar' })
    expect(out.landingPage).toEqual({ id: 'lp-webinar', name: 'Webinar signup', status: 'published' })
    expect(h.repos().funnelSteps.get('fs-draft-1')?.landingPageId).toBe('lp-webinar')
  })
  it('M36.A07 invalid: missing page, unknown page, step of another funnel', async () => {
    await h.invalid('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-draft-1' }, 'landingPageId')
    await h.reason('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-draft-1', landingPageId: 'nope' }, 'not_found')
    await h.reason('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-web-1', landingPageId: 'lp-home' }, 'invalid_state')
  })

  it('M36.A08 smoke sets the goal', async () => {
    const out = await h.ok('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: 'Bought' })
    expect(out).toMatchObject({ goalStepId: 'fs-draft-1', goalLabel: 'Bought' })
    expect(h.repos().funnels.get('fun-draft')?.goalLabel).toBe('Bought')
  })
  it('M36.A08 invalid: empty label, foreign step, stale version', async () => {
    await h.invalid('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: '' }, 'goalLabel')
    await h.reason('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-web-1', goalLabel: 'x' }, 'invalid_state')
    await h.reason('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: 'x', expectedVersion: 4 }, 'version_conflict')
  })

  it('M36.A09 smoke publishes once every step has a live page and a goal exists', async () => {
    await h.ok('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-draft-1', landingPageId: 'lp-home' })
    await h.ok('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: 'Seen' })
    const out = await h.ok('M36.A09', { funnelId: 'fun-draft' })
    expect(out).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().funnels.get('fun-draft')?.status).toBe('published')
  })
  it('M36.A09 invalid state: no steps, no goal, unpublished page', async () => {
    const f = await h.ok('M36.A01', { name: 'Empty' })
    await h.reason('M36.A09', { funnelId: f.id }, 'invalid_state')
    await h.reason('M36.A09', { funnelId: 'fun-draft' }, 'invalid_state')
    await h.ok('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: 'Seen' })
    await h.reason('M36.A09', { funnelId: 'fun-draft' }, 'invalid_state')
    await h.reason('M36.A09', { funnelId: 'nope' }, 'not_found')
  })

  it('M36.A10 smoke computes metrics from events', async () => {
    const m = await h.ok('M36.A10', { funnelId: 'fun-webinar' })
    expect(m).toMatchObject({ entered: 6, converted: 2, conversionRate: 0.3333, goalLabel: 'Webinar registered' })
    expect(m.steps.map((s: { visits: number; uniqueContacts: number; dropOffFromPrevious: number | null }) => [s.visits, s.uniqueContacts, s.dropOffFromPrevious])).toEqual([[6, 4, null], [4, 4, 0.3333], [2, 2, 0.5]])
  })
  it('M36.A10 windowing, empty funnels and invalid ranges', async () => {
    const win = await h.ok('M36.A10', { funnelId: 'fun-webinar', from: '2026-01-05T00:00:00.000Z' })
    expect(win).toMatchObject({ entered: 0, conversionRate: null })
    expect(await h.ok('M36.A10', { funnelId: 'fun-draft' })).toMatchObject({ entered: 0, converted: 0, conversionRate: null })
    await h.invalid('M36.A10', { funnelId: 'fun-webinar', from: '2026-02-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' }, 'from')
    await h.invalid('M36.A10', { funnelId: 'fun-webinar', from: 'yesterday' }, 'from')
    await h.reason('M36.A10', { funnelId: 'nope' }, 'not_found')
  })

  it('joins: funnel events link to contacts, and metrics honour workspace scope', async () => {
    const contacts = h.repos().funnelEvents.list({ where: { stepId: 'fs-web-3' } }).map((e) => e.contactId)
    expect(contacts.every((c) => h.repos().contacts.get(c!) !== undefined)).toBe(true)
    expect(await h.fail('M36.A02', { funnelId: 'fun-webinar' }, 'other')).toMatchObject({ code: 'handler_error', reason: 'not_found' })
  })
})

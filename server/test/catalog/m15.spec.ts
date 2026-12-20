import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

const FUTURE = '2026-02-01T10:00:00.000Z'

describe('M15 Campaigns', () => {
  const h = useHarness()
  const c = coverage('M15', h)
  const camp = (over: Record<string, unknown> = {}) => h.ok('M15.A01', { name: `C-${Math.random()}`, channel: 'email', ...over })
  /** A campaign that is ready to launch: audience, one step, schedule. */
  async function ready(contactIds = ['contact-j3-unbooked-1', 'contact-j3-unbooked-2']) {
    const x = await camp()
    await h.ok('M15.A04', { campaignId: x.id, contactIds })
    await h.ok('M15.A05', { campaignId: x.id, templateId: 'tpl-welcome', channel: 'email' })
    await h.ok('M15.A06', { campaignId: x.id, startsAt: FUTURE })
    return x
  }

  c.smoke('M15.A01', 'creates a draft campaign that get and list find', async () => {
    const x = await camp({ name: 'Autumn', goal: 'Sell' })
    expect(x).toMatchObject({ status: 'draft', channel: 'email', goal: 'Sell', launchedAt: null })
    expect((await h.ok('M15.A02', { campaignId: x.id })).stepCount).toBe(0)
    expect((await h.ok('M15.A03', { status: 'draft' })).items.map((i: { id: string }) => i.id)).toContain(x.id)
    expect(h.db.get<{ e: string }>('SELECT external_campaign_id AS e FROM campaigns WHERE id = ?', x.id)?.e).toMatch(/^CMP-[0-9A-F]{8}$/)
  })
  c.invalid('M15.A01', 'unknown channel', { name: 'x', channel: 'pigeon' }, 'channel')

  c.smoke('M15.A02', 'returns steps and audience count for the seeded welcome series', async () => {
    const x = await h.ok('M15.A02', { campaignId: 'camp-welcome-series' })
    expect(x).toMatchObject({ status: 'active', stepCount: 2, audienceCount: 7 })
    expect(x.steps.map((s: { templateId: string }) => s.templateId)).toEqual(['tpl-welcome', 'tpl-followup-sms'])
  })
  c.invalid('M15.A02', 'missing id', {}, 'campaignId')
  it('M15.A02 unknown and other-workspace campaigns are not_found', async () => {
    expect(reason(await h.fail('M15.A02', { campaignId: 'nope' }))).toBe('not_found')
    expect((await h.run('M15.A02', { campaignId: 'camp-welcome-series' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M15.A03', 'lists campaigns including the migrated attribution ones', async () => {
    const all = await h.ok('M15.A03', {})
    expect(all.total).toBe(6)
    expect((await h.ok('M15.A03', { status: 'paused' })).items.map((i: { id: string }) => i.id)).toEqual(['camp-winback'])
    expect((await h.ok('M15.A03', { channel: 'sms' })).total).toBe(1)
    expect((await h.ok('M15.A03', { status: 'completed' })).items).toEqual([])
  })
  c.invalid('M15.A03', 'limit above cap', { limit: 101 }, 'limit')

  c.smoke('M15.A04', 'replaces the audience, skipping opted-out contacts (reads contacts)', async () => {
    const x = await camp()
    const r = await h.ok('M15.A04', { campaignId: x.id, contactIds: ['contact-sarah-chen', 'contact-sarah-okafor', 'contact-unique-omar'] })
    expect(r).toMatchObject({ added: 2, removed: 0, skippedOptOut: ['contact-unique-omar'], audienceCount: 2 })
    const r2 = await h.ok('M15.A04', { campaignId: x.id, contactIds: ['contact-sarah-chen'] })
    expect(r2).toMatchObject({ added: 0, removed: 1, audienceCount: 1 })
    expect((await h.ok('M15.A02', { campaignId: x.id })).audienceCount).toBe(1)
  })
  c.invalid('M15.A04', 'too many contacts', { campaignId: 'a', contactIds: Array.from({ length: 201 }, (_, n) => `c${n}`) }, 'contactIds')
  it('M15.A04 lists every missing contact and changes nothing', async () => {
    const x = await camp()
    const before = h.counts()
    const r = await h.run('M15.A04', { campaignId: x.id, contactIds: ['contact-sarah-chen', 'ghost-1', 'ghost-2'] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.reason).toBe('not_found')
    expect(h.counts()).toEqual(before)
  })
  it('M15.A04 refuses active campaigns and stale versions', async () => {
    expect(reason(await h.fail('M15.A04', { campaignId: 'camp-welcome-series', contactIds: [] }))).toBe('invalid_state')
    const x = await camp()
    expect(reason(await h.fail('M15.A04', { campaignId: x.id, contactIds: [], expectedVersion: 9 }))).toBe('version_conflict')
  })

  c.smoke('M15.A05', 'adds a step using a template and orders it', async () => {
    const x = await camp()
    await h.ok('M15.A05', { campaignId: x.id, templateId: 'tpl-welcome', channel: 'email' })
    const s = await h.ok('M15.A05', { campaignId: x.id, templateId: 'tpl-welcome', channel: 'email', delayHours: 24, position: 1 })
    expect(s).toMatchObject({ position: 1, stepCount: 2, delayHours: 24 })
    expect((await h.ok('M15.A02', { campaignId: x.id })).steps.map((st: { position: number }) => st.position)).toEqual([1, 2])
  })
  c.invalid('M15.A05', 'delay too long', { campaignId: 'a', templateId: 'b', channel: 'email', delayHours: 721 }, 'delayHours')
  it('M15.A05 checks the template exists and fits the channel (reads templates)', async () => {
    const x = await camp()
    expect(reason(await h.fail('M15.A05', { campaignId: x.id, templateId: 'ghost', channel: 'email' }))).toBe('not_found')
    expect(reason(await h.fail('M15.A05', { campaignId: x.id, templateId: 'tpl-followup-sms', channel: 'email' }))).toBe('validation_failed')
    expect(reason(await h.fail('M15.A05', { campaignId: 'camp-welcome-series', templateId: 'tpl-welcome', channel: 'email' }))).toBe('invalid_state')
  })

  c.smoke('M15.A06', 'schedules a draft campaign', async () => {
    const x = await camp()
    const s = await h.ok('M15.A06', { campaignId: x.id, startsAt: FUTURE, endsAt: '2026-02-10T10:00:00.000Z' })
    expect(s).toMatchObject({ status: 'scheduled', startsAt: FUTURE })
    expect((await h.ok('M15.A02', { campaignId: x.id })).endsAt).toBe('2026-02-10T10:00:00.000Z')
  })
  c.invalid('M15.A06', 'start is not a timestamp', { campaignId: 'a', startsAt: 'tomorrow' }, 'startsAt')
  it('M15.A06 rejects a past start or an end before the start, and active campaigns', async () => {
    const x = await camp()
    expect(reason(await h.fail('M15.A06', { campaignId: x.id, startsAt: '2026-01-05T08:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M15.A06', { campaignId: x.id, startsAt: FUTURE, endsAt: '2026-01-30T00:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M15.A06', { campaignId: 'camp-welcome-series', startsAt: FUTURE }))).toBe('invalid_state')
    expect(reason(await h.fail('M15.A06', { campaignId: x.id, startsAt: FUTURE, expectedVersion: 5 }))).toBe('version_conflict')
    expect((await h.ok('M15.A02', { campaignId: x.id })).status).toBe('draft')
  })

  c.smoke('M15.A07', 'launches a ready campaign and records local sends only', async () => {
    const x = await ready()
    const before = h.counts()
    const l = await h.ok('M15.A07', { campaignId: x.id })
    expect(l).toMatchObject({ status: 'active', recipients: 2, skippedOptOut: 0, launchedAt: '2026-01-05T09:00:00.000Z' })
    const after = h.counts()
    expect(after.campaign_events).toBe((before.campaign_events ?? 0) + 3)
    for (const t of ['emails', 'crm_messages', 'tasks']) expect(after[t]).toBe(before[t])
    expect((await h.ok('M15.A10', { campaignId: x.id })).sent).toBe(2)
  })
  c.invalid('M15.A07', 'zero version', { campaignId: 'a', expectedVersion: 0 }, 'expectedVersion')
  it('M15.A07 declares external effects, and refuses incomplete, active and stale campaigns', async () => {
    expect(h.registry.get('M15.A07')?.summary.effects).toEqual(expect.arrayContaining(['write', 'external']))
    expect(reason(await h.fail('M15.A07', { campaignId: 'camp-spring-promo' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M15.A07', { campaignId: 'camp-welcome-series' }))).toBe('invalid_state')
    const x = await ready()
    expect(reason(await h.fail('M15.A07', { campaignId: x.id, expectedVersion: 99 }))).toBe('version_conflict')
    expect((await h.ok('M15.A02', { campaignId: x.id })).status).toBe('scheduled')
  })
  it('M15.A07 skips contacts who opted out after the audience was set (reads contacts)', async () => {
    const x = await ready()
    h.db.run('UPDATE contacts SET marketing_opt_in = 0 WHERE id = ?', 'contact-j3-unbooked-2')
    const l = await h.ok('M15.A07', { campaignId: x.id })
    expect(l).toMatchObject({ recipients: 1, skippedOptOut: 1 })
  })
  it('M15.A07 refuses when nobody can receive marketing, and a second launch changes nothing', async () => {
    const x = await ready(['contact-j3-unbooked-1'])
    h.db.run('UPDATE contacts SET marketing_opt_in = 0 WHERE id = ?', 'contact-j3-unbooked-1')
    const before = h.counts()
    expect(reason(await h.fail('M15.A07', { campaignId: x.id }))).toBe('precondition_failed')
    expect(h.counts()).toEqual(before)
    const y = await ready()
    await h.ok('M15.A07', { campaignId: y.id })
    const mid = h.counts()
    expect(reason(await h.fail('M15.A07', { campaignId: y.id }))).toBe('invalid_state')
    expect(h.counts()).toEqual(mid)
  })

  c.smoke('M15.A08', 'pauses an active campaign and records the event', async () => {
    const p = await h.ok('M15.A08', { campaignId: 'camp-welcome-series' })
    expect(p.status).toBe('paused')
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM campaign_events WHERE campaign_id = 'camp-welcome-series' AND type = 'pause'")?.n).toBe(1)
  })
  c.invalid('M15.A08', 'missing id', {}, 'campaignId')
  it('M15.A08 only pauses active campaigns', async () => {
    expect(reason(await h.fail('M15.A08', { campaignId: 'camp-winback' }))).toBe('invalid_state')
    expect(reason(await h.fail('M15.A08', { campaignId: 'camp-spring-promo' }))).toBe('invalid_state')
    expect(reason(await h.fail('M15.A08', { campaignId: 'camp-welcome-series', expectedVersion: 7 }))).toBe('version_conflict')
  })

  c.smoke('M15.A09', 'resumes a paused campaign', async () => {
    expect(h.registry.get('M15.A09')?.summary.effects).toEqual(expect.arrayContaining(['write', 'external']))
    const r = await h.ok('M15.A09', { campaignId: 'camp-winback' })
    expect(r.status).toBe('active')
    expect((await h.ok('M15.A03', { status: 'active' })).items.map((i: { id: string }) => i.id)).toContain('camp-winback')
  })
  c.invalid('M15.A09', 'zero version', { campaignId: 'a', expectedVersion: 0 }, 'expectedVersion')
  it('M15.A09 only resumes paused campaigns', async () => {
    expect(reason(await h.fail('M15.A09', { campaignId: 'camp-welcome-series' }))).toBe('invalid_state')
    expect(reason(await h.fail('M15.A09', { campaignId: 'nope' }))).toBe('not_found')
  })

  c.smoke('M15.A10', 'computes seeded counts, rates and per-step numbers', async () => {
    const p = await h.ok('M15.A10', { campaignId: 'camp-welcome-series' })
    expect(p).toMatchObject({ sent: 9, opened: 4, clicked: 2, replied: 1, openRate: 0.4444, clickRate: 0.2222, replyRate: 0.1111 })
    expect(p.perStep).toMatchObject([{ position: 1, sent: 6, opened: 4 }, { position: 2, sent: 3, opened: 0 }])
    expect((await h.ok('M15.A10', { campaignId: 'camp-welcome-series', since: '2026-01-04T00:00:00.000Z' })).sent).toBe(3)
  })
  c.invalid('M15.A10', 'bad since', { campaignId: 'a', since: 'last week' }, 'since')
  it('M15.A10 an empty campaign gives zeros, an unknown one is not_found', async () => {
    expect(await h.ok('M15.A10', { campaignId: 'camp-spring-promo' })).toEqual({ sent: 0, opened: 0, clicked: 0, replied: 0, openRate: 0, clickRate: 0, replyRate: 0, perStep: [] })
    expect(reason(await h.fail('M15.A10', { campaignId: 'nope' }))).toBe('not_found')
  })

  it('M15 lifecycle: draft, schedule, launch, pause, resume, performance', async () => {
    const x = await ready()
    await h.ok('M15.A07', { campaignId: x.id })
    await h.ok('M15.A08', { campaignId: x.id })
    await h.ok('M15.A09', { campaignId: x.id })
    expect((await h.ok('M15.A02', { campaignId: x.id })).status).toBe('active')
    expect((await h.ok('M15.A10', { campaignId: x.id })).sent).toBe(2)
  })

  c.complete()
})

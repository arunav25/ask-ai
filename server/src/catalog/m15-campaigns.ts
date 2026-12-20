import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CAMPAIGN_STATUSES, CHANNELS } from '../domain/types.js'
import type { Campaign, CampaignStep } from '../domain/types.js'
import { type ExecutionContext, defineAction, defineModule } from '../registry/index.js'
import {
  LIMITS, assertTransition, checkVersion, envelope, expectedVersion, fail, id, isoInstant, mapStorageErrors, must, newId, nowIso, openSlot,
  page, pageInput, queryPage, repos,
} from './_shared/core.js'

const channel = z.enum(CHANNELS)
const status = z.enum(CAMPAIGN_STATUSES)
const summary = z.object({
  id: z.string(), name: z.string(), channel, status, goal: z.string().nullable(), startsAt: z.string().nullable(), endsAt: z.string().nullable(),
  launchedAt: z.string().nullable(), version: z.number().int(),
})
const toSummary = (c: Campaign) => ({
  id: c.id, name: c.name, channel: c.channel, status: c.status, goal: c.goal, startsAt: c.startsAt, endsAt: c.endsAt, launchedAt: c.launchedAt, version: c.version,
})
const stepOut = z.object({ id: z.string(), position: z.number().int(), channel, templateId: z.string(), delayHours: z.number().int(), version: z.number().int() })
const toStep = (s: CampaignStep) => ({ id: s.id, position: s.position, channel: s.channel, templateId: s.templateId, delayHours: s.delayHours, version: s.version })

/** Bumps the campaign version after a change to its audience or steps, and checks the caller's version first. */
function touch(ctx: ExecutionContext, c: Campaign, expected: number | undefined): Campaign {
  checkVersion(c, expected, 'campaign')
  return repos(ctx).campaigns.update(c.id, c.version, {})
}
const EDITABLE = ['draft', 'scheduled', 'paused'] as const

const createCampaign = defineAction({
  id: 'M15.A01', moduleId: 'M15', name: 'Create campaign',
  description: 'Create an empty draft outreach campaign on one channel.',
  input: z.object({ name: z.string().trim().min(1).max(120), channel, goal: z.string().max(300).optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      toSummary(
        repos(ctx).campaigns.insert({
          name: i.name, channel: i.channel, externalCampaignId: `CMP-${randomUUID().slice(0, 8).toUpperCase()}`, status: 'draft', goal: i.goal ?? null,
          startsAt: null, endsAt: null, launchedAt: null,
        }),
      ),
    ),
})

const getCampaign = defineAction({
  id: 'M15.A02', moduleId: 'M15', name: 'Get campaign details',
  description: 'Get a campaign with its message steps and audience size.',
  input: z.object({ campaignId: id }).strict(),
  output: summary.extend({ stepCount: z.number().int(), audienceCount: z.number().int(), steps: z.array(stepOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const c = must(r.campaigns, i.campaignId, 'campaign')
    const steps = r.campaignSteps.list({ where: { campaignId: c.id }, orderBy: 'position' })
    return { ...toSummary(c), stepCount: steps.length, audienceCount: r.campaignAudience.count({ campaignId: c.id }), steps: steps.map(toStep) }
  },
})

const listCampaigns = defineAction({
  id: 'M15.A03', moduleId: 'M15', name: 'List campaigns',
  description: 'List campaigns, optionally by name (contains), status or channel. Use to find a campaign id such as the Facebook campaign. Empty result is an empty list.',
  input: z.object({ query: z.string().trim().min(1).max(100).optional(), status: status.optional(), channel: channel.optional(), ...pageInput }).strict(),
  output: envelope(summary),
  effects: ['read'],
  execute: async (i, ctx) => {
    const { rows, total } = queryPage<Campaign>(ctx, 'campaigns', [i.query ? ["name LIKE ? ESCAPE '\\'", `%${i.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`] : undefined, i.status ? ['status = ?', i.status] : undefined, i.channel ? ['channel = ?', i.channel] : undefined], 'name, id', i)
    return page(rows.map(toSummary), total, i)
  },
})

const setAudience = defineAction({
  id: 'M15.A04', moduleId: 'M15', name: 'Set campaign audience',
  description: 'Replace the audience of a draft, scheduled or paused campaign. Contacts that opted out of marketing are skipped.',
  input: z.object({ campaignId: id, contactIds: z.array(id).max(LIMITS.audiencePerCall), expectedVersion: expectedVersion.optional() }).strict(),
  output: z.object({ added: z.number().int(), removed: z.number().int(), skippedOptOut: z.array(z.string()), audienceCount: z.number().int(), version: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const c = must(r.campaigns, i.campaignId, 'campaign')
        assertTransition('campaign', c.status, EDITABLE, 'change the audience')
        checkVersion(c, i.expectedVersion, 'campaign')
        const wanted = [...new Set(i.contactIds)]
        const contacts = wanted.map((cid) => r.contacts.get(cid))
        const missing = wanted.filter((_, n) => !contacts[n])
        if (missing.length) fail('not_found', 'Some contacts were not found.', { entity: 'contact', ids: missing })
        const skippedOptOut = wanted.filter((_, n) => !contacts[n]?.marketingOptIn || contacts[n]?.archived)
        const keep = new Set(wanted.filter((cid) => !skippedOptOut.includes(cid)))
        const current = r.campaignAudience.list({ where: { campaignId: c.id } })
        let removed = 0
        for (const m of current) {
          if (!keep.has(m.contactId)) {
            ctx.storage.run('DELETE FROM campaign_audience_members WHERE id = ? AND workspace_id = ?', m.id, ctx.workspace.id)
            removed++
          }
        }
        const have = new Set(current.map((m) => m.contactId))
        let added = 0
        for (const cid of keep) {
          if (!have.has(cid)) {
            r.campaignAudience.insert({ campaignId: c.id, contactId: cid })
            added++
          }
        }
        const updated = touch(ctx, c, undefined)
        return { added, removed, skippedOptOut, audienceCount: r.campaignAudience.count({ campaignId: c.id }), version: updated.version }
      }),
    ),
})

const addStep = defineAction({
  id: 'M15.A05', moduleId: 'M15', name: 'Add campaign message step',
  description: 'Add a message step using an existing template to a draft, scheduled or paused campaign.',
  input: z.object({ campaignId: id, templateId: id, channel, delayHours: z.number().int().min(0).max(720).default(0), position: z.number().int().min(1).optional() }).strict(),
  output: stepOut.extend({ stepCount: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const c = must(r.campaigns, i.campaignId, 'campaign')
        const t = must(r.templates, i.templateId, 'template')
        assertTransition('campaign', c.status, EDITABLE, 'add a step')
        if (t.kind !== i.channel) fail('validation_failed', `A ${t.kind} template cannot be sent on the ${i.channel} channel.`, { fieldErrors: [{ key: 'channel', code: 'template_kind', message: `Template kind is ${t.kind}.` }] })
        if (r.campaignSteps.count({ campaignId: c.id }) >= LIMITS.stepsPerParent) fail('limit_exceeded', 'The campaign has too many steps.', { limit: LIMITS.stepsPerParent })
        const position = openSlot(ctx, 'campaign_steps', 'campaign_id', c.id, i.position)
        const row = r.campaignSteps.insert({ campaignId: c.id, position, channel: i.channel, templateId: t.id, delayHours: i.delayHours })
        touch(ctx, c, undefined)
        return { ...toStep(row), stepCount: r.campaignSteps.count({ campaignId: c.id }) }
      }),
    ),
})

const setSchedule = defineAction({
  id: 'M15.A06', moduleId: 'M15', name: 'Set campaign schedule',
  description: 'Set the start and optional end time of a draft or scheduled campaign. The start must be in the future.',
  input: z.object({ campaignId: id, startsAt: isoInstant, endsAt: isoInstant.optional(), expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const c = must(r.campaigns, i.campaignId, 'campaign')
        assertTransition('campaign', c.status, ['draft', 'scheduled'], 'set the schedule')
        checkVersion(c, i.expectedVersion, 'campaign')
        const errors: Array<{ key: string; code: string; message: string }> = []
        if (Date.parse(i.startsAt) <= ctx.clock.now().getTime()) errors.push({ key: 'startsAt', code: 'past', message: 'The start must be in the future.' })
        if (i.endsAt && Date.parse(i.endsAt) <= Date.parse(i.startsAt)) errors.push({ key: 'endsAt', code: 'before_start', message: 'The end must be after the start.' })
        if (errors.length) fail('validation_failed', 'The schedule is not valid.', { fieldErrors: errors })
        return toSummary(r.campaigns.update(c.id, c.version, { startsAt: i.startsAt, endsAt: i.endsAt ?? null, status: 'scheduled' }))
      }),
    ),
})

const launch = defineAction({
  id: 'M15.A07', moduleId: 'M15', name: 'Launch campaign',
  description: 'Launch a draft or scheduled campaign to its audience. Simulated: writes local send records only. Needs confirmation.',
  input: z.object({ campaignId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary.extend({ recipients: z.number().int(), skippedOptOut: z.number().int() }),
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const c = must(r.campaigns, i.campaignId, 'campaign')
        assertTransition('campaign', c.status, ['draft', 'scheduled'], 'launch')
        checkVersion(c, i.expectedVersion, 'campaign')
        const members = r.campaignAudience.list({ where: { campaignId: c.id }, orderBy: 'createdAt' })
        const steps = r.campaignSteps.list({ where: { campaignId: c.id }, orderBy: 'position' })
        const missing = [members.length === 0 && 'audience', steps.length === 0 && 'steps', !c.startsAt && 'schedule'].filter(Boolean)
        if (missing.length) fail('precondition_failed', 'The campaign is not ready to launch.', { missing })
        // Opt-out is re-read at launch: contacts may have opted out since the audience was set.
        const eligible = members.filter((m) => {
          const contact = r.contacts.get(m.contactId)
          return contact?.marketingOptIn && !contact.archived
        })
        if (eligible.length === 0) fail('precondition_failed', 'No audience member can receive marketing.', { missing: ['eligible_audience'] })
        const now = nowIso(ctx)
        const firstStep = steps[0] as CampaignStep
        r.campaignEvents.insert({ id: newId('cev'), campaignId: c.id, contactId: null, stepId: null, type: 'launch', occurredAt: now })
        for (const m of eligible) r.campaignEvents.insert({ id: newId('cev'), campaignId: c.id, contactId: m.contactId, stepId: firstStep.id, type: 'sent', occurredAt: now })
        const updated = r.campaigns.update(c.id, c.version, { status: 'active', launchedAt: now })
        return { ...toSummary(updated), recipients: eligible.length, skippedOptOut: members.length - eligible.length }
      }),
    ),
})

const lifecycleEvent = (ctx: ExecutionContext, c: Campaign, type: 'pause' | 'resume', to: 'paused' | 'active', expected: number | undefined) => {
  const r = repos(ctx)
  checkVersion(c, expected, 'campaign')
  r.campaignEvents.insert({ id: newId('cev'), campaignId: c.id, contactId: null, stepId: null, type, occurredAt: nowIso(ctx) })
  return toSummary(r.campaigns.update(c.id, c.version, { status: to }))
}

const pause = defineAction({
  id: 'M15.A08', moduleId: 'M15', name: 'Pause campaign',
  description: 'Pause an active campaign so no further steps go out.',
  input: z.object({ campaignId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const c = must(repos(ctx).campaigns, i.campaignId, 'campaign')
        assertTransition('campaign', c.status, ['active'], 'pause')
        return lifecycleEvent(ctx, c, 'pause', 'paused', i.expectedVersion)
      }),
    ),
})

const resume = defineAction({
  id: 'M15.A09', moduleId: 'M15', name: 'Resume campaign',
  description: 'Resume a paused campaign so remaining steps go out again. Simulated. Needs confirmation.',
  input: z.object({ campaignId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const c = must(repos(ctx).campaigns, i.campaignId, 'campaign')
        assertTransition('campaign', c.status, ['paused'], 'resume')
        return lifecycleEvent(ctx, c, 'resume', 'active', i.expectedVersion)
      }),
    ),
})

const counts = z.object({ sent: z.number().int(), opened: z.number().int(), clicked: z.number().int(), replied: z.number().int() })
const performance = defineAction({
  id: 'M15.A10', moduleId: 'M15', name: 'Get campaign performance',
  description: 'Get sent, open, click and reply counts and rates for a campaign, overall and per step. Empty campaign gives zeros.',
  input: z.object({ campaignId: id, since: isoInstant.optional() }).strict(),
  output: counts.extend({
    openRate: z.number(), clickRate: z.number(), replyRate: z.number(),
    perStep: z.array(counts.extend({ stepId: z.string(), position: z.number().int() })),
  }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const c = must(repos(ctx).campaigns, i.campaignId, 'campaign')
    const since = i.since ?? '0000-01-01T00:00:00.000Z'
    // Opens, clicks and replies count distinct contacts, so a contact who opens twice counts once.
    const rows = ctx.storage.all<{ step_id: string | null; type: string; n: number }>(
      `SELECT step_id, type, CASE WHEN type = 'sent' THEN COUNT(*) ELSE COUNT(DISTINCT contact_id) END AS n
       FROM campaign_events WHERE workspace_id = ? AND campaign_id = ? AND occurred_at >= ? AND type IN ('sent','open','click','reply')
       GROUP BY step_id, type`,
      ctx.workspace.id, c.id, since,
    )
    const total = { sent: 0, opened: 0, clicked: 0, replied: 0 }
    const key = { sent: 'sent', open: 'opened', click: 'clicked', reply: 'replied' } as const
    const steps = new Map<string, typeof total>()
    for (const row of rows) {
      const k = key[row.type as keyof typeof key]
      total[k] += row.n
      if (row.step_id) {
        const s = steps.get(row.step_id) ?? { sent: 0, opened: 0, clicked: 0, replied: 0 }
        s[k] += row.n
        steps.set(row.step_id, s)
      }
    }
    const rate = (n: number) => (total.sent === 0 ? 0 : Math.round((n / total.sent) * 10_000) / 10_000)
    const defs = repos(ctx).campaignSteps.list({ where: { campaignId: c.id }, orderBy: 'position' })
    return {
      ...total, openRate: rate(total.opened), clickRate: rate(total.clicked), replyRate: rate(total.replied),
      perStep: defs.map((s) => ({ stepId: s.id, position: s.position, ...(steps.get(s.id) ?? { sent: 0, opened: 0, clicked: 0, replied: 0 }) })),
    }
  },
})

export default defineModule({
  id: 'M15',
  name: 'Campaigns',
  description: 'Coordinate audience-based outreach campaigns.',
  actions: [createCampaign, getCampaign, listCampaigns, setAudience, addStep, setSchedule, launch, pause, resume, performance],
})

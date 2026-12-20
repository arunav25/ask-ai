import { z } from 'zod'
import { type LeadFacts, classifyLeads } from '../domain/leadEligibility.js'
import { LEAD_REASONS } from '../domain/policy.js'
import { LEAD_STATUSES, type Lead, type LeadStatus } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { readJson, writeJson } from './_shared/json.js'
import { likeContains, paginate } from './_shared/page.js'
import { expectedVersion, idSchema, moneyCents, pageInput, pageOutput, reasonText, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'
import { assertActiveUser, assertLiveContact, insertOpportunity } from './_shared/salesHelpers.js'

export const LEAD_TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  new: ['contacted', 'qualified', 'unqualified'],
  contacted: ['qualified', 'unqualified', 'new'],
  qualified: ['contacted', 'unqualified', 'converted'],
  unqualified: ['new'],
  converted: [],
}
function assertLeadTransition(from: LeadStatus, to: LeadStatus, id: string): void {
  if (!LEAD_TRANSITIONS[from].includes(to)) fail('invalid_state', `Lead cannot go from ${from} to ${to} (id: ${id})`)
}

const nstr = z.string().nullable()
const answer = z.union([z.string().max(200), z.number(), z.boolean()])
const answersSchema = z.record(z.string(), answer)
const leadOut = z.object({
  id: z.string(), version: z.number().int(), contactId: z.string(), campaignId: nstr, status: z.enum(LEAD_STATUSES),
  ownerId: nstr, source: nstr, score: z.number().int(), qualification: answersSchema, disqualifiedReason: nstr, convertedOpportunityId: nstr,
}).strict()

const view = (l: Lead): z.infer<typeof leadOut> => ({
  id: l.id, version: l.version, contactId: l.contactId, campaignId: l.campaignId, status: l.status, ownerId: l.ownerId, source: l.source, score: l.score,
  qualification: readJson(answersSchema, l.qualificationJson, {}), disqualifiedReason: l.disqualifiedReason, convertedOpportunityId: l.convertedOpportunityId,
})
const must = (s: Scope, id: string): Lead => mustFind(s.repos.leads, id, 'Lead')
const log = (s: Scope, l: Lead, kind: string): void =>
  logActivity(s, { kind: `lead.${kind}`, entityType: 'lead', entityId: l.id, contactId: l.contactId, summary: `Lead ${kind} (id: ${l.id})` })
const assertEditable = (l: Lead): void => {
  if (l.status === 'converted') fail('invalid_state', `Lead is converted and cannot change (id: ${l.id})`)
}
const leadId = { leadId: idSchema }
const M = 'M03'

/** Row limit of the rich search. A mutable object so a test can lower it. */
export const SEARCH_LIMITS = { rich: 2000 }

export default defineModule({
  id: M,
  name: 'Leads',
  description: 'Sales leads: qualification, scoring, ownership and conversion to opportunities.',
  actions: [
    defineAction({
      id: 'M03.A01', moduleId: M, name: 'Create lead',
      description: 'Creates a new lead for a contact. Use when: capturing a prospect, logging an inquiry. Returns: the lead.',
      input: z.object({ contactId: idSchema, campaignId: idSchema.optional(), ownerId: idSchema.optional(), source: shortText.optional(), score: z.number().int().min(0).max(100).default(0) }).strict(),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        assertLiveContact(s, i.contactId)
        if (i.campaignId && !s.repos.campaigns.get(i.campaignId)) fail('invalid_reference', `Campaign does not exist (id: ${i.campaignId})`)
        if (i.ownerId) assertActiveUser(s, i.ownerId)
        const l = s.repos.leads.insert({ id: s.newId('lead'), contactId: i.contactId, campaignId: i.campaignId ?? null, status: 'new', ownerId: i.ownerId ?? null, source: i.source ?? null, score: i.score })
        log(s, l, 'created')
        return view(l)
      }),
    }),
    defineAction({
      id: 'M03.A02', moduleId: M, name: 'Get lead details',
      description: 'Returns one lead. Use when: viewing a lead, checking status or score. Returns: the lead with qualification answers.',
      input: z.object(leadId).strict(),
      output: leadOut,
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => view(must(s, i.leadId))),
    }),
    defineAction({
      id: 'M03.A03', moduleId: M, name: 'Search leads',
      description: 'Searches leads by contact name, status, owner, campaign, contact or minimum score. Use when: listing leads. Returns: a page of summaries.',
      input: z.object({
        query: z.string().trim().max(100).optional(), status: z.enum(LEAD_STATUSES).optional(), ownerId: idSchema.optional(),
        campaignId: idSchema.optional(), contactId: idSchema.optional(), minScore: z.number().int().min(0).max(100).optional(),
        createdFrom: z.iso.datetime().optional().describe('Created at or after this instant (inclusive).'),
        createdTo: z.iso.datetime().optional().describe('Created before this instant (exclusive).'),
        source: shortText.optional(),
        facts: z.boolean().optional().describe('Adds createdAt, campaignId, source, outreach and hasActiveBooking to each item.'),
        excludeReplied: z.boolean().optional().describe('Leaves out leads with an inbound message after the first outbound one.'),
        excludeActiveBooking: z.boolean().optional().describe('Leaves out leads with a booked appointment.'),
        quietDays: z.number().int().min(1).max(90).optional().describe('Keeps contacted leads silent for this many whole local days, and never-contacted leads.'),
        ...pageInput,
      }).strict().refine((v) => !v.createdFrom || !v.createdTo || v.createdFrom < v.createdTo, { message: 'createdFrom must be before createdTo', path: ['createdTo'] }),
      output: pageOutput(z.object({
        id: z.string(), version: z.number().int(), contactName: z.string(), status: z.string(), score: z.number().int(), ownerId: nstr,
        createdAt: z.string().optional(), campaignId: nstr.optional(), source: nstr.optional(),
        outreach: z.enum(['never', 'awaiting_reply', 'replied']).optional(), hasActiveBooking: z.boolean().optional(),
      }).strict()).extend({ truncated: z.boolean().optional().describe('True when the search stopped at its row limit, so more leads may match.'), excluded: z.array(z.object({ leadId: z.string(), reason: z.enum(LEAD_REASONS) }).strict()).optional() }),
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => {
        const w = ['l.workspace_id = ?']
        const params: (string | number)[] = [s.ws]
        const eq = (col: string, v: string | undefined): void => { if (v !== undefined) { w.push(`${col} = ?`); params.push(v) } }
        if (i.query) { w.push("(c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\'"); params.push(likeContains(i.query)) }
        eq('l.status', i.status); eq('l.owner_id', i.ownerId); eq('l.campaign_id', i.campaignId); eq('l.contact_id', i.contactId)
        if (i.minScore !== undefined) { w.push('l.score >= ?'); params.push(i.minScore) }
        const from = 'leads l JOIN contacts c ON c.id = l.contact_id AND c.workspace_id = l.workspace_id'
        const map = (r: Record<string, unknown>) => ({ id: String(r.id), version: Number(r.version), contactName: String(r.contact_name), status: String(r.status), score: Number(r.score), ownerId: r.owner_id === null ? null : String(r.owner_id) })
        const select = "l.id, l.version, c.first_name || ' ' || c.last_name AS contact_name, l.status, l.score, l.owner_id"
        const rich = i.facts || i.excludeReplied || i.excludeActiveBooking || i.quietDays !== undefined || i.createdFrom !== undefined || i.createdTo !== undefined || i.source !== undefined
        if (!rich) return paginate(s, { select, from, where: w.join(' AND '), params, order: 'c.last_name, c.first_name, l.id', map }, i)

        // Facts come from two grouped subqueries, not one query per lead.
        const rows = s.db.all<Record<string, unknown>>(
          `SELECT ${select}, l.created_at, l.campaign_id, l.source,
             (SELECT MIN(m.sent_at) FROM crm_messages m JOIN crm_conversations cv ON cv.id = m.conversation_id WHERE cv.lead_id = l.id AND cv.workspace_id = l.workspace_id AND m.direction = 'outbound') AS first_outbound,
             (SELECT MAX(m.sent_at) FROM crm_messages m JOIN crm_conversations cv ON cv.id = m.conversation_id WHERE cv.lead_id = l.id AND cv.workspace_id = l.workspace_id AND m.direction = 'inbound') AS last_inbound,
             EXISTS (SELECT 1 FROM appointments a WHERE a.lead_id = l.id AND a.workspace_id = l.workspace_id AND a.status = 'booked') AS booked
           FROM ${from} WHERE ${w.join(' AND ')} ORDER BY l.created_at, l.id LIMIT ?`,
          ...params, SEARCH_LIMITS.rich,
        )
        const facts: LeadFacts[] = rows.map((r) => ({
          id: String(r.id), createdAt: String(r.created_at), campaignId: r.campaign_id === null ? null : String(r.campaign_id), source: r.source === null ? null : String(r.source),
          firstOutboundAt: r.first_outbound === null ? null : String(r.first_outbound), lastInboundAt: r.last_inbound === null ? null : String(r.last_inbound), hasActiveBooking: Number(r.booked) === 1,
        }))
        const byId = new Map(rows.map((r) => [String(r.id), r]))
        const res = classifyLeads(facts, {
          window: i.createdFrom !== undefined || i.createdTo !== undefined ? { start: i.createdFrom ?? '0000-01-01T00:00:00.000Z', end: i.createdTo ?? '9999-12-31T23:59:59.999Z' } : undefined,
          source: i.source, excludeReplied: i.excludeReplied ?? false, excludeActiveBooking: i.excludeActiveBooking ?? false,
          quietDays: i.quietDays, now: new Date(s.now()), tz: s.repos.workspace.get().timezone,
        })
        const page = res.eligible.slice(i.offset, i.offset + i.limit)
        const next = i.offset + page.length
        return {
          items: page.map((f) => ({
            ...map(byId.get(f.id) as Record<string, unknown>),
            createdAt: f.createdAt, campaignId: f.campaignId, source: f.source, outreach: f.outreach, hasActiveBooking: f.hasActiveBooking,
          })),
          total: res.eligible.length, limit: i.limit, offset: i.offset, nextOffset: next < res.eligible.length ? next : null,
          excluded: res.excluded.slice(0, 200),
          ...(rows.length >= SEARCH_LIMITS.rich ? { truncated: true } : {}),
        }
      }),
    }),
    defineAction({
      id: 'M03.A04', moduleId: M, name: 'Update lead details',
      description: 'Changes lead status (new, contacted, qualified) or campaign. Disqualify and convert have their own actions. Use when: progressing a lead. Returns: the lead.',
      input: z.object({ ...leadId, status: z.enum(['new', 'contacted', 'qualified']).optional(), campaignId: idSchema.nullable().optional(), expectedVersion }).strict()
        .refine((v) => v.status !== undefined || v.campaignId !== undefined, { message: 'status or campaignId is required', path: ['status'] }),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertEditable(l)
        const patch: Parameters<typeof s.repos.leads.update>[2] = {}
        if (i.status !== undefined && i.status !== l.status) {
          assertLeadTransition(l.status, i.status, l.id)
          patch.status = i.status
        }
        if (i.campaignId !== undefined) {
          if (i.campaignId && !s.repos.campaigns.get(i.campaignId)) fail('invalid_reference', `Campaign does not exist (id: ${i.campaignId})`)
          patch.campaignId = i.campaignId
        }
        if (l.status === 'unqualified' && patch.status) patch.disqualifiedReason = null
        const n = updateRow(s.repos.leads, l, i.expectedVersion, patch)
        if (patch.status) log(s, n, 'status_changed')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M03.A05', moduleId: M, name: 'Assign lead owner',
      description: 'Assigns an active user as lead owner, or clears it with null. Use when: routing a lead to a rep. Returns: the lead.',
      input: z.object({ ...leadId, ownerId: idSchema.nullable(), expectedVersion }).strict(),
      output: leadOut,
      effects: ['write'],
      verify: { readActionId: 'M03.A02', readInput: (o: { id: string }) => ({ leadId: o.id }), compare: ['ownerId'] },
      // The owner is a value to set, not a record the step changes.
      scope: { noun: 'leads', targets: (i: { leadId: string }) => [i.leadId], describe: { readActionId: 'M03.A02', readInput: (id) => ({ leadId: id }), label: (l: { id: string; status: string; ownerId: string | null }) => `Lead ${l.id} (${l.status}${l.ownerId ? `, owner ${l.ownerId}` : ', no owner'})` } },
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertEditable(l)
        if (i.ownerId) assertActiveUser(s, i.ownerId)
        const n = updateRow(s.repos.leads, l, i.expectedVersion, { ownerId: i.ownerId })
        log(s, n, 'owner_changed')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M03.A06', moduleId: M, name: 'Set lead source',
      description: 'Sets or clears where the lead came from. Use when: correcting attribution. Returns: the lead.',
      input: z.object({ ...leadId, source: shortText.nullable(), expectedVersion }).strict(),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertEditable(l)
        return view(updateRow(s.repos.leads, l, i.expectedVersion, { source: i.source }))
      }),
    }),
    defineAction({
      id: 'M03.A07', moduleId: M, name: 'Record qualification answers',
      description: 'Merges qualification answers (question to value) into the lead. Use when: logging budget or timeline answers. Returns: the lead with all answers.',
      input: z.object({ ...leadId, answers: z.record(z.string().min(1).max(60), answer).refine((a) => Object.keys(a).length >= 1 && Object.keys(a).length <= 20, 'between 1 and 20 answers'), expectedVersion }).strict(),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertEditable(l)
        const merged = { ...readJson(answersSchema, l.qualificationJson, {}), ...i.answers }
        if (Object.keys(merged).length > 40) fail('limit_exceeded', `Too many qualification answers (id: ${l.id})`)
        const n = updateRow(s.repos.leads, l, i.expectedVersion, { qualificationJson: writeJson(merged) })
        log(s, n, 'qualification_recorded')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M03.A08', moduleId: M, name: 'Update lead score',
      description: 'Sets the lead score from 0 to 100. Use when: rescoring a lead. Returns: the lead.',
      input: z.object({ ...leadId, score: z.number().int().min(0).max(100), expectedVersion }).strict(),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertEditable(l)
        return view(updateRow(s.repos.leads, l, i.expectedVersion, { score: i.score }))
      }),
    }),
    defineAction({
      id: 'M03.A09', moduleId: M, name: 'Disqualify lead with reason',
      description: 'Marks a lead unqualified and stores the reason. Use when: a lead is not a fit. Returns: the lead.',
      input: z.object({ ...leadId, reason: reasonText, expectedVersion }).strict(),
      output: leadOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        assertLeadTransition(l.status, 'unqualified', l.id)
        const n = updateRow(s.repos.leads, l, i.expectedVersion, { status: 'unqualified', disqualifiedReason: i.reason })
        log(s, n, 'disqualified')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M03.A10', moduleId: M, name: 'Convert lead to opportunity',
      description: 'Converts a qualified or contacted lead into an open opportunity. Cannot be undone. Use when: a lead is ready for the pipeline. Returns: lead and opportunity ids.',
      input: z.object({ ...leadId, pipelineId: idSchema.optional(), stageId: idSchema.optional(), name: shortText.optional(), valueCents: moneyCents.default(0), expectedVersion }).strict(),
      output: z.object({ leadId: z.string(), leadVersion: z.number().int(), opportunityId: z.string(), pipelineId: z.string(), stageId: z.string() }).strict(),
      effects: ['destructive'],
      execute: (i, ctx) => write(ctx, (s) => {
        const l = must(s, i.leadId)
        if (l.status === 'converted') fail('invalid_state', `Lead is already converted (id: ${l.id})`)
        if (l.status !== 'qualified' && l.status !== 'contacted') fail('invalid_state', `Lead must be qualified or contacted to convert (id: ${l.id})`)
        const contact = s.repos.contacts.get(l.contactId)
        if (!contact) fail('invalid_reference', `Contact does not exist (id: ${l.contactId})`)
        const company = contact.companyId ? s.repos.companies.get(contact.companyId) : undefined
        const opp = insertOpportunity(s, {
          name: i.name ?? `${company?.name ?? `${contact.firstName} ${contact.lastName}`} opportunity`,
          contactId: contact.id, companyId: company?.id ?? null, leadId: l.id, ownerId: l.ownerId, valueCents: i.valueCents, currency: 'USD', expectedClose: null,
          pipelineId: i.pipelineId, stageId: i.stageId,
        })
        const n = updateRow(s.repos.leads, l, i.expectedVersion, { status: 'converted', convertedOpportunityId: opp.id })
        log(s, n, 'converted')
        return { leadId: n.id, leadVersion: n.version, opportunityId: opp.id, pipelineId: opp.pipelineId, stageId: opp.stageId }
      }),
    }),
  ],
})

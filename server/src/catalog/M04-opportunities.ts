import { z } from 'zod'
import type { Opportunity } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { currency, expectedVersion, idSchema, isoDate, moneyCents, pageInput, pageOutput, reasonText, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'
import { assertActiveUser, insertOpportunity } from './_shared/salesHelpers.js'

const nstr = z.string().nullable()
const oppOut = z.object({
  id: z.string(), version: z.number().int(), name: z.string(),
  contactId: nstr, companyId: nstr, leadId: nstr, pipelineId: z.string(), stageId: z.string(), ownerId: nstr,
  valueCents: z.number().int(), currency: z.string(), expectedClose: nstr,
  status: z.enum(['open', 'won', 'lost']), lostReason: nstr, closedAt: nstr,
}).strict()

const view = (o: Opportunity): z.infer<typeof oppOut> => ({
  id: o.id, version: o.version, name: o.name, contactId: o.contactId, companyId: o.companyId, leadId: o.leadId,
  pipelineId: o.pipelineId, stageId: o.stageId, ownerId: o.ownerId, valueCents: o.valueCents, currency: o.currency,
  expectedClose: o.expectedClose, status: o.status, lostReason: o.lostReason, closedAt: o.closedAt,
})
const must = (s: Scope, id: string): Opportunity => mustFind(s.repos.opportunities, id, 'Opportunity')
const log = (s: Scope, o: Opportunity, kind: string): void =>
  logActivity(s, { kind: `opportunity.${kind}`, entityType: 'opportunity', entityId: o.id, contactId: o.contactId, summary: `Opportunity ${kind} (id: ${o.id})` })
const oppId = { opportunityId: idSchema }
const M = 'M04'

export default defineModule({
  id: M,
  name: 'Opportunities',
  description: 'Sales opportunities moving through pipeline stages to won or lost.',
  actions: [
    defineAction({
      id: 'M04.A01', moduleId: M, name: 'Create opportunity',
      description: 'Creates an open opportunity for a contact or company. Defaults to the default pipeline first stage. Use when: starting a deal. Returns: the opportunity.',
      input: z.object({
        name: shortText, contactId: idSchema.optional(), companyId: idSchema.optional(), leadId: idSchema.optional(),
        pipelineId: idSchema.optional(), stageId: idSchema.optional(), ownerId: idSchema.optional(),
        valueCents: moneyCents.default(0), currency: currency.default('USD'), expectedClose: isoDate.optional(),
      }).strict().refine((v) => v.contactId || v.companyId, { message: 'contactId or companyId is required', path: ['contactId'] }),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => view(insertOpportunity(s, {
        name: i.name, contactId: i.contactId ?? null, companyId: i.companyId ?? null, leadId: i.leadId ?? null, ownerId: i.ownerId ?? null,
        valueCents: i.valueCents, currency: i.currency, expectedClose: i.expectedClose ?? null, pipelineId: i.pipelineId, stageId: i.stageId,
      }))),
    }),
    defineAction({
      id: 'M04.A02', moduleId: M, name: 'Get opportunity details',
      description: 'Returns one opportunity. Use when: viewing a deal. Returns: the opportunity with stage, value and status.',
      input: z.object(oppId).strict(),
      output: oppOut,
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => view(must(s, i.opportunityId))),
    }),
    defineAction({
      id: 'M04.A03', moduleId: M, name: 'Search opportunities',
      description: 'Searches opportunities by name, status, stage, owner, contact, company or minimum value. Use when: listing deals. Returns: a page of summaries.',
      input: z.object({
        query: z.string().trim().max(100).optional(), status: z.enum(['open', 'won', 'lost']).optional(),
        pipelineId: idSchema.optional(), stageId: idSchema.optional(), ownerId: idSchema.optional(),
        contactId: idSchema.optional(), companyId: idSchema.optional(), minValueCents: moneyCents.optional(), ...pageInput,
      }).strict(),
      output: pageOutput(z.object({ id: z.string(), version: z.number().int(), name: z.string(), stageId: z.string(), status: z.string(), valueCents: z.number().int() }).strict()),
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => {
        const w = ['workspace_id = ?']
        const params: (string | number)[] = [s.ws]
        const eq = (col: string, v: string | undefined): void => { if (v !== undefined) { w.push(`${col} = ?`); params.push(v) } }
        if (i.query) { w.push("name LIKE ? ESCAPE '\\'"); params.push(likeContains(i.query)) }
        eq('status', i.status); eq('pipeline_id', i.pipelineId); eq('stage_id', i.stageId); eq('owner_id', i.ownerId)
        eq('contact_id', i.contactId); eq('company_id', i.companyId)
        if (i.minValueCents !== undefined) { w.push('value_cents >= ?'); params.push(i.minValueCents) }
        return paginate(s, {
          select: 'id, version, name, stage_id, status, value_cents', from: 'opportunities', where: w.join(' AND '), params, order: 'name, id',
          map: (r) => ({ id: String(r.id), version: Number(r.version), name: String(r.name), stageId: String(r.stage_id), status: String(r.status), valueCents: Number(r.value_cents) }),
        }, i)
      }),
    }),
    defineAction({
      id: 'M04.A04', moduleId: M, name: 'Update opportunity value',
      description: 'Sets the deal value in cents and optionally the currency. Use when: a quote changes. Returns: the updated opportunity.',
      input: z.object({ ...oppId, valueCents: moneyCents, currency: currency.optional(), expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = updateRow(s.repos.opportunities, must(s, i.opportunityId), i.expectedVersion, { valueCents: i.valueCents, ...(i.currency ? { currency: i.currency } : {}) })
        log(s, o, 'value_changed')
        return view(o)
      }),
    }),
    defineAction({
      id: 'M04.A05', moduleId: M, name: 'Move opportunity to stage',
      description: 'Moves an open opportunity to another stage of its own pipeline. Use when: a deal progresses. Returns: the updated opportunity.',
      input: z.object({ ...oppId, stageId: idSchema, expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = must(s, i.opportunityId)
        if (o.status !== 'open') fail('invalid_state', `Opportunity is closed (id: ${o.id})`)
        const st = mustFind(s.repos.pipelineStages, i.stageId, 'Stage')
        if (st.pipelineId !== o.pipelineId) fail('invalid_state', `Stage belongs to another pipeline (id: ${st.id})`)
        if (st.archived) fail('invalid_state', `Stage is archived (id: ${st.id})`)
        if (st.id === o.stageId) return view(o)
        const n = updateRow(s.repos.opportunities, o, i.expectedVersion, { stageId: st.id })
        log(s, n, 'stage_changed')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M04.A06', moduleId: M, name: 'Assign opportunity owner',
      description: 'Assigns an active user as owner, or clears it with null. Use when: handing over a deal. Returns: the updated opportunity.',
      input: z.object({ ...oppId, ownerId: idSchema.nullable(), expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = must(s, i.opportunityId)
        if (i.ownerId) assertActiveUser(s, i.ownerId)
        const n = updateRow(s.repos.opportunities, o, i.expectedVersion, { ownerId: i.ownerId })
        log(s, n, 'owner_changed')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M04.A07', moduleId: M, name: 'Set expected close date',
      description: 'Sets or clears the expected close date. Use when: a forecast date changes. Returns: the updated opportunity.',
      input: z.object({ ...oppId, expectedClose: isoDate.nullable(), expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => view(updateRow(s.repos.opportunities, must(s, i.opportunityId), i.expectedVersion, { expectedClose: i.expectedClose }))),
    }),
    defineAction({
      id: 'M04.A08', moduleId: M, name: 'Mark opportunity won',
      description: 'Closes an open opportunity as won. Use when: a deal is signed. Returns: the closed opportunity.',
      input: z.object({ ...oppId, expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = must(s, i.opportunityId)
        if (o.status !== 'open') fail('invalid_state', `Opportunity is already closed (id: ${o.id})`)
        const n = updateRow(s.repos.opportunities, o, i.expectedVersion, { status: 'won', closedAt: s.now() })
        log(s, n, 'won')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M04.A09', moduleId: M, name: 'Mark opportunity lost',
      description: 'Closes an open opportunity as lost with a reason. Use when: a deal falls through. Returns: the closed opportunity.',
      input: z.object({ ...oppId, lostReason: reasonText, expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = must(s, i.opportunityId)
        if (o.status !== 'open') fail('invalid_state', `Opportunity is already closed (id: ${o.id})`)
        const n = updateRow(s.repos.opportunities, o, i.expectedVersion, { status: 'lost', lostReason: i.lostReason, closedAt: s.now() })
        log(s, n, 'lost')
        return view(n)
      }),
    }),
    defineAction({
      id: 'M04.A10', moduleId: M, name: 'Reopen closed opportunity',
      description: 'Reopens a won or lost opportunity at its current stage. Use when: a closed deal revives. Returns: the open opportunity.',
      input: z.object({ ...oppId, expectedVersion }).strict(),
      output: oppOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const o = must(s, i.opportunityId)
        if (o.status === 'open') fail('invalid_state', `Opportunity is not closed (id: ${o.id})`)
        const n = updateRow(s.repos.opportunities, o, i.expectedVersion, { status: 'open', lostReason: null, closedAt: null })
        log(s, n, 'reopened')
        return view(n)
      }),
    }),
  ],
})

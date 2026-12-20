import { z } from 'zod'
import type { Funnel, FunnelStep, GoalKind } from '../domain/types.js'
import { defineModule } from '../registry/index.js'
import type { Repos } from '../storage/repos/index.js'
import { actFor, conflict, deleteWhere, ExpectedVersion, Id, invalid, isPermutation, Limit, need, newId, nowIso, Offset, paginate, patchRow, PublishStatus, withRepos } from './_web/shared.js'

const M = 'M36'
const act = actFor(M)

const GoalKindSchema = z.enum(['step_reached', 'form_submitted', 'purchase'])
const FunnelOut = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  websiteId: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  goalKind: GoalKindSchema.nullable(),
  goalStepId: z.string().nullable(),
  goalValueCents: z.number().nullable(),
  publishedAt: z.string().nullable(),
  version: z.number(),
})
const toOut = (f: Funnel): z.input<typeof FunnelOut> => ({
  id: f.id, name: f.name, description: f.description, websiteId: f.websiteId, status: f.status, goalKind: f.goalKind,
  goalStepId: f.goalStepId, goalValueCents: f.goalValueCents, publishedAt: f.publishedAt, version: f.version,
})
const StepOut = z.object({ id: z.string(), position: z.number(), name: z.string(), landingPageId: z.string().nullable() })
const stepOut = (s: FunnelStep) => ({ id: s.id, position: s.position, name: s.name, landingPageId: s.landingPageId })
const steps = (r: Repos, funnelId: string): FunnelStep[] => r.funnelSteps.list({ where: { funnelId }, orderBy: 'position' })

/** Writes positions 1..n in the given order. */
function renumber(r: Repos, ordered: FunnelStep[]): void {
  ordered.forEach((s, idx) => {
    if (s.position !== idx + 1) r.funnelSteps.update(s.id, s.version, { position: idx + 1 })
  })
}

export default defineModule({
  id: M,
  name: 'Funnels',
  description: 'Configure ordered journeys toward conversion.',
  actions: [
    act(1, 'Create funnel', 'Create an empty draft funnel, optionally tied to a website.', ['write'],
      z.object({ name: z.string().trim().min(1).max(100), description: z.string().trim().max(500).optional(), websiteId: Id.optional() }),
      FunnelOut,
      (i, ctx) => withRepos(ctx, (r) => {
        if (i.websiteId) need(r.websites.get(i.websiteId), 'Website', i.websiteId)
        return toOut(r.funnels.insert({ id: newId('fn'), name: i.name, description: i.description ?? null, websiteId: i.websiteId ?? null, status: 'draft', goalKind: null, goalStepId: null, goalValueCents: null, publishedAt: null }))
      })),
    act(2, 'Get funnel definition', 'Return a funnel with its ordered steps and the landing page behind each step.', ['read'],
      z.object({ funnelId: Id }),
      FunnelOut.extend({ steps: z.array(StepOut.extend({ landingPage: z.object({ id: z.string(), title: z.string(), status: PublishStatus, formId: z.string().nullable() }).nullable() })) }),
      (i, ctx) => withRepos(ctx, (r) => {
        const f = need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        return {
          ...toOut(f),
          steps: steps(r, f.id).map((s) => {
            const lp = s.landingPageId ? r.landingPages.get(s.landingPageId) : undefined
            return { ...stepOut(s), landingPage: lp ? { id: lp.id, title: lp.title, status: lp.status, formId: lp.formId } : null }
          }),
        }
      })),
    act(3, 'List funnels', 'List funnels with step counts. An empty list is a valid result.', ['read'],
      z.object({ status: z.enum(['draft', 'published']).optional(), websiteId: Id.optional(), limit: Limit, offset: Offset }),
      z.object({ funnels: z.array(FunnelOut.pick({ id: true, name: true, status: true, websiteId: true }).extend({ stepCount: z.number() })), total: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const where: { status?: Funnel['status']; websiteId?: string } = {}
        if (i.status) where.status = i.status
        if (i.websiteId) where.websiteId = i.websiteId
        const { items, total } = paginate(r.funnels.list({ where, orderBy: 'name' }), i.limit, i.offset)
        return { total, funnels: items.map((f) => ({ id: f.id, name: f.name, status: f.status, websiteId: f.websiteId, stepCount: r.funnelSteps.count({ funnelId: f.id }) })) }
      })),
    act(4, 'Add funnel step', 'Insert a step at a position (default: the end). Later steps shift down.', ['write'],
      z.object({ funnelId: Id, name: z.string().trim().min(1).max(100), position: z.number().int().min(1).optional(), landingPageId: Id.optional() }),
      z.object({ funnelId: z.string(), steps: z.array(StepOut) }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        if (i.landingPageId) need(r.landingPages.get(i.landingPageId), 'Landing page', i.landingPageId)
        const existing = steps(r, i.funnelId)
        const position = i.position ?? existing.length + 1
        if (position > existing.length + 1) throw invalid('Position is past the end of the funnel.', { position, max: existing.length + 1 })
        const created = r.funnelSteps.insert({ id: newId('step'), funnelId: i.funnelId, position: existing.length + 1, name: i.name, landingPageId: i.landingPageId ?? null })
        const ordered = [...existing]
        ordered.splice(position - 1, 0, created)
        renumber(r, ordered)
        return { funnelId: i.funnelId, steps: steps(r, i.funnelId).map(stepOut) }
      })),
    act(5, 'Reorder funnel steps', 'Set the order of all steps. The list must contain every step once.', ['write'],
      z.object({ funnelId: Id, stepIds: z.array(Id).min(1).max(50) }),
      z.object({ funnelId: z.string(), steps: z.array(StepOut) }),
      (i, ctx) => withRepos(ctx, (r) => {
        need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        const existing = steps(r, i.funnelId)
        if (!isPermutation(i.stepIds, existing.map((s) => s.id))) throw invalid('stepIds must list every step of the funnel exactly once.', { expected: existing.map((s) => s.id) })
        renumber(r, i.stepIds.map((id) => existing.find((s) => s.id === id)!))
        return { funnelId: i.funnelId, steps: steps(r, i.funnelId).map(stepOut) }
      })),
    act(6, 'Remove funnel step', 'Delete a step and its recorded events. Clears the funnel goal if it pointed at this step.', ['destructive'],
      z.object({ funnelId: Id, stepId: Id }),
      z.object({ removedStepId: z.string(), removedEvents: z.number(), goalCleared: z.boolean(), steps: z.array(StepOut) }),
      (i, ctx) => withRepos(ctx, (r) => {
        const f = need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        const s = need(r.funnelSteps.get(i.stepId), 'Funnel step', i.stepId)
        if (s.funnelId !== f.id) throw invalid('The step belongs to a different funnel.', { stepId: i.stepId })
        const remaining = steps(r, f.id).filter((x) => x.id !== s.id)
        if (f.status === 'published' && remaining.length === 0) throw conflict('invalid_state', 'A published funnel cannot be left without steps.', { funnelId: f.id })
        const goalCleared = f.goalStepId === s.id
        if (goalCleared) r.funnels.update(f.id, f.version, { goalStepId: null, goalKind: null })
        const removedEvents = deleteWhere(ctx, 'funnel_events', 'step_id', s.id)
        deleteWhere(ctx, 'funnel_steps', 'id', s.id)
        renumber(r, steps(r, f.id))
        return { removedStepId: s.id, removedEvents, goalCleared, steps: steps(r, f.id).map(stepOut) }
      })),
    act(7, 'Link landing page to step', 'Point a funnel step at a landing page, or unlink it with a null landingPageId.', ['write'],
      z.object({ stepId: Id, landingPageId: Id.nullable(), expectedVersion: ExpectedVersion }),
      StepOut.extend({ funnelId: z.string(), landingPageTitle: z.string().nullable(), version: z.number() }),
      (i, ctx) => withRepos(ctx, (r) => {
        const lp = i.landingPageId ? need(r.landingPages.get(i.landingPageId), 'Landing page', i.landingPageId) : undefined
        const s = patchRow(r.funnelSteps, 'Funnel step', i.stepId, i.expectedVersion, { landingPageId: i.landingPageId })
        return { ...stepOut(s), funnelId: s.funnelId, landingPageTitle: lp?.title ?? null, version: s.version }
      })),
    act(8, 'Set funnel conversion goal', 'Define what counts as a conversion. Step goals need a step of this funnel. A form goal needs a form on that step page.', ['write'],
      z.object({ funnelId: Id, kind: GoalKindSchema, stepId: Id.optional(), valueCents: z.number().int().min(0).max(100_000_000).optional(), expectedVersion: ExpectedVersion })
        .refine((v) => v.kind === 'purchase' || v.stepId !== undefined, { message: 'stepId is required for step_reached and form_submitted goals', path: ['stepId'] }),
      FunnelOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const f = need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        let stepId: string | null = null
        if (i.stepId) {
          const s = need(r.funnelSteps.get(i.stepId), 'Funnel step', i.stepId)
          if (s.funnelId !== f.id) throw invalid('The step belongs to a different funnel.', { stepId: i.stepId })
          stepId = s.id
          if (i.kind === 'form_submitted') {
            const lp = s.landingPageId ? r.landingPages.get(s.landingPageId) : undefined
            if (!lp?.formId) throw invalid('The step has no landing page with a form attached.', { stepId: s.id })
          }
        }
        return toOut(patchRow(r.funnels, 'Funnel', f.id, i.expectedVersion, { goalKind: i.kind as GoalKind, goalStepId: stepId, goalValueCents: i.valueCents ?? null }))
      })),
    act(9, 'Publish funnel', 'Simulated publish. Needs steps that all link to published landing pages, and a goal.', ['write', 'external'],
      z.object({ funnelId: Id, expectedVersion: ExpectedVersion }),
      FunnelOut,
      (i, ctx) => withRepos(ctx, (r) => {
        const f = need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        if (f.status === 'published') throw conflict('already_published', 'The funnel is already published.')
        const list = steps(r, f.id)
        const problems: string[] = []
        if (list.length === 0) problems.push('no steps')
        if (!f.goalKind) problems.push('no conversion goal')
        for (const s of list) {
          const lp = s.landingPageId ? r.landingPages.get(s.landingPageId) : undefined
          if (!lp) problems.push(`step ${s.name} has no landing page`)
          else if (lp.status !== 'published') problems.push(`step ${s.name} links to unpublished page ${lp.title}`)
        }
        if (problems.length) throw conflict('not_publishable', `The funnel is not ready to publish: ${problems.join('; ')}.`, { problems })
        return toOut(patchRow(r.funnels, 'Funnel', f.id, i.expectedVersion, { status: 'published', publishedAt: nowIso(ctx) }))
      })),
    act(10, 'Get funnel conversion metrics', 'Return visits, conversions and rates per step, from recorded funnel events. Unique contacts are counted.', ['read'],
      z.object({ funnelId: Id }),
      z.object({
        funnelId: z.string(),
        steps: z.array(z.object({ stepId: z.string(), position: z.number(), name: z.string(), visitors: z.number(), conversions: z.number(), conversionRate: z.number() })),
        overall: z.object({ visitors: z.number(), conversions: z.number(), conversionRate: z.number(), valueCents: z.number() }),
      }),
      (i, ctx) => withRepos(ctx, (r) => {
        const f = need(r.funnels.get(i.funnelId), 'Funnel', i.funnelId)
        const list = steps(r, f.id)
        const events = r.funnelEvents.list({ where: { funnelId: f.id } })
        const uniq = (stepId: string, kind: 'visit' | 'conversion'): number => new Set(events.filter((e) => e.stepId === stepId && e.kind === kind).map((e) => e.contactId)).size
        const rate = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 10_000) / 10_000)
        const rows = list.map((s) => {
          const visitors = uniq(s.id, 'visit')
          const conversions = uniq(s.id, 'conversion')
          return { stepId: s.id, position: s.position, name: s.name, visitors, conversions, conversionRate: rate(conversions, visitors) }
        })
        const entry = rows[0]?.visitors ?? 0
        const goalRow = rows.find((s) => s.stepId === f.goalStepId) ?? rows[rows.length - 1]
        const conversions = goalRow?.conversions ?? 0
        return { funnelId: f.id, steps: rows, overall: { visitors: entry, conversions, conversionRate: rate(conversions, entry), valueCents: conversions * (f.goalValueCents ?? 0) } }
      })),
  ],
})

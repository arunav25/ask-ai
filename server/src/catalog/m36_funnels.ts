import { z } from 'zod'
import { FUNNEL_STATUSES, type Funnel, PAGE_STATUSES, type StepStat, funnelMetrics } from '../domain/batchF.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'
import { name } from './_content.js'

const M = 'M36'
const funnelOut = z.object({
  id: z.string(), version: z.number().int(), name: z.string(), description: z.string(), status: z.enum(FUNNEL_STATUSES),
  goalStepId: z.string().nullable(), goalLabel: z.string().nullable(), publishedAt: z.string().nullable(),
})
const toFunnel = (f: Funnel) => ({ id: f.id, version: f.version, name: f.name, description: f.description, status: f.status, goalStepId: f.goalStepId, goalLabel: f.goalLabel, publishedAt: f.publishedAt })
const stepOut = z.object({ id: z.string(), name: z.string(), position: z.number().int(), landingPageId: z.string().nullable() })
const stepsOf = (r: ReturnType<typeof kit>['r'], funnelId: string) =>
  r.funnelSteps.list({ where: { funnelId }, orderBy: 'position' }).map((s) => ({ id: s.id, name: s.name, position: s.position, landingPageId: s.landingPageId }))

function ownStep(r: ReturnType<typeof kit>['r'], funnelId: string, stepId: string, field = 'stepId') {
  const s = need(r.funnelSteps, stepId, field)
  if (s.funnelId !== funnelId) throw invalid('step_not_in_funnel', 'The step belongs to another funnel.', { field })
  return s
}

export default defineModule({
  id: M,
  name: 'Funnels',
  description: 'Build multi-step funnels over landing pages.',
  actions: [
    defineAction({
      id: 'M36.A01', moduleId: M, name: 'Create funnel',
      description: 'Create a draft funnel with a unique name.',
      input: z.strictObject({ name, description: z.string().max(1000).optional() }),
      output: funnelOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => toFunnel(r.funnels.insert({ name: input.name, description: input.description ?? '', status: 'draft', goalStepId: null, goalLabel: null, publishedAt: null })))
      },
    }),
    defineAction({
      id: 'M36.A02', moduleId: M, name: 'Get funnel definition',
      description: 'Get a funnel with its ordered steps and the status of each linked landing page.',
      input: z.strictObject({ funnelId: id }),
      output: funnelOut.extend({ steps: z.array(stepOut.extend({ landingPage: z.object({ id: z.string(), name: z.string(), status: z.enum(PAGE_STATUSES) }).nullable() })) }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const f = need(r.funnels, input.funnelId, 'funnelId')
        const steps = stepsOf(r, f.id).map((s) => {
          const lp = s.landingPageId ? r.landingPages.get(s.landingPageId) : undefined
          return { ...s, landingPage: lp ? { id: lp.id, name: lp.name, status: lp.status } : null }
        })
        return { ...toFunnel(f), steps }
      },
    }),
    defineAction({
      id: 'M36.A03', moduleId: M, name: 'List funnels',
      description: 'List funnels by name text and status, with step counts.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), status: z.enum(FUNNEL_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), name: z.string(), status: z.enum(FUNNEL_STATUSES), stepCount: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("t.name LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.name AS name, t.status AS status, (SELECT COUNT(*) FROM funnel_steps s WHERE s.funnel_id = t.id) AS stepCount',
          from: 'funnels t', where, params, order: 't.name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M36.A04', moduleId: M, name: 'Add funnel step',
      description: 'Add a step to a funnel at the end or at a 1-based position, optionally linked to a landing page.',
      input: z.strictObject({ funnelId: id, name, landingPageId: id.optional(), position: z.number().int().min(1).max(50).optional(), expectedVersion: ver }),
      output: z.object({ step: stepOut, steps: z.array(stepOut), funnelVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          if (input.landingPageId) need(r.landingPages, input.landingPageId, 'landingPageId')
          const existing = r.funnelSteps.list({ where: { funnelId: f.id }, orderBy: 'position' })
          const at = input.position ?? existing.length + 1
          if (at > existing.length + 1) throw invalid('position_out_of_range', `Position must be between 1 and ${existing.length + 1}.`, { field: 'position' })
          for (const s of existing.filter((x) => x.position >= at).reverse()) r.funnelSteps.update(s.id, s.version, { position: s.position + 1 })
          const created = r.funnelSteps.insert({ funnelId: f.id, name: input.name, position: at, landingPageId: input.landingPageId ?? null })
          const bumped = patch(r.funnels, f, input.expectedVersion, {})
          const steps = stepsOf(r, f.id)
          return { step: steps.find((s) => s.id === created.id)!, steps, funnelVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M36.A05', moduleId: M, name: 'Reorder funnel steps',
      description: 'Set the order of all steps of a funnel from a full list of step IDs.',
      input: z.strictObject({ funnelId: id, stepIds: z.array(id).min(1).max(50), expectedVersion: ver }),
      output: z.object({ steps: z.array(stepOut), funnelVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          const current = r.funnelSteps.list({ where: { funnelId: f.id } })
          const given = new Set(input.stepIds)
          if (given.size !== input.stepIds.length || given.size !== current.length || !current.every((s) => given.has(s.id))) {
            throw invalid('not_a_permutation', 'stepIds must list every step of the funnel exactly once.')
          }
          const byId = new Map(current.map((s) => [s.id, s]))
          input.stepIds.forEach((sid, i) => {
            const s = byId.get(sid)!
            if (s.position !== i + 1) r.funnelSteps.update(s.id, s.version, { position: i + 1 })
          })
          const bumped = patch(r.funnels, f, input.expectedVersion, {})
          return { steps: stepsOf(r, f.id), funnelVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M36.A06', moduleId: M, name: 'Remove funnel step',
      description: 'Remove a step and its recorded events from a funnel. A goal on that step is cleared.',
      input: z.strictObject({ funnelId: id, stepId: id, expectedVersion: ver }),
      output: z.object({ removedStepId: z.string(), removedEvents: z.number().int(), goalCleared: z.boolean(), steps: z.array(stepOut), funnelVersion: z.number().int() }),
      // destructive: the step and its event history are deleted.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          const s = ownStep(r, f.id, input.stepId)
          const all = r.funnelSteps.list({ where: { funnelId: f.id }, orderBy: 'position' })
          if (f.status === 'published' && all.length === 1) throw invalid('last_step', 'A published funnel needs at least one step.')
          const removedEvents = r.funnelEvents.count({ stepId: s.id })
          const goalCleared = f.goalStepId === s.id
          // The goal reference goes first, so the foreign key never dangles.
          const bumped = patch(r.funnels, f, input.expectedVersion, goalCleared ? { goalStepId: null, goalLabel: null } : {})
          r.deleteFunnelStep(s.id)
          all.filter((x) => x.id !== s.id).forEach((x, i) => { if (x.position !== i + 1) r.funnelSteps.update(x.id, x.version, { position: i + 1 }) })
          return { removedStepId: s.id, removedEvents, goalCleared, steps: stepsOf(r, f.id), funnelVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M36.A07', moduleId: M, name: 'Link landing page to step',
      description: 'Point a funnel step at a landing page.',
      input: z.strictObject({ funnelId: id, stepId: id, landingPageId: id, expectedVersion: ver }),
      output: z.object({ step: stepOut, landingPage: z.object({ id: z.string(), name: z.string(), status: z.enum(PAGE_STATUSES) }), funnelVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          const s = ownStep(r, f.id, input.stepId)
          const lp = need(r.landingPages, input.landingPageId, 'landingPageId')
          const updated = r.funnelSteps.update(s.id, s.version, { landingPageId: lp.id })
          const bumped = patch(r.funnels, f, input.expectedVersion, {})
          return {
            step: { id: updated.id, name: updated.name, position: updated.position, landingPageId: updated.landingPageId },
            landingPage: { id: lp.id, name: lp.name, status: lp.status }, funnelVersion: bumped.version,
          }
        })
      },
    }),
    defineAction({
      id: 'M36.A08', moduleId: M, name: 'Set funnel conversion goal',
      description: 'Mark a step as the conversion goal and label it. Reaching it counts as a conversion.',
      input: z.strictObject({ funnelId: id, stepId: id, goalLabel: z.string().trim().min(1).max(100), expectedVersion: ver }),
      output: funnelOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          const s = ownStep(r, f.id, input.stepId)
          return toFunnel(patch(r.funnels, f, input.expectedVersion, { goalStepId: s.id, goalLabel: input.goalLabel }))
        })
      },
    }),
    defineAction({
      id: 'M36.A09', moduleId: M, name: 'Publish funnel',
      description: 'Publish a funnel. It needs steps, a goal and a published landing page on every step. Simulated: only a local record changes.',
      input: z.strictObject({ funnelId: id, expectedVersion: ver }),
      output: funnelOut,
      // external: publishing opens the funnel to real visitors.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso: now } = kit(ctx)
        return tx(ctx, () => {
          const f = need(r.funnels, input.funnelId, 'funnelId')
          checkVersion(f, input.expectedVersion)
          if (f.status === 'published') return toFunnel(f)
          const steps = r.funnelSteps.list({ where: { funnelId: f.id } })
          if (steps.length === 0) throw invalid('no_steps', 'Add a step before publishing.')
          if (!f.goalStepId) throw invalid('no_goal', 'Set a conversion goal before publishing.')
          const bad = steps.filter((s) => !s.landingPageId || r.landingPages.get(s.landingPageId)?.status !== 'published').map((s) => s.id)
          if (bad.length) throw invalid('steps_without_published_page', 'Every step needs a published landing page.', { stepIds: bad })
          return toFunnel(patch(r.funnels, f, input.expectedVersion, { status: 'published', publishedAt: now() }))
        })
      },
    }),
    defineAction({
      id: 'M36.A10', moduleId: M, name: 'Get funnel conversion metrics',
      description: 'Report visits, unique contacts, drop-off and conversion rate per funnel step, optionally within a time window.',
      input: z.strictObject({ funnelId: id, from: iso.optional(), to: iso.optional() })
        .refine((v) => !v.from || !v.to || Date.parse(v.from) <= Date.parse(v.to), { message: 'from must not be after to', path: ['from'] }),
      output: z.object({
        funnelId: z.string(), goalStepId: z.string().nullable(), goalLabel: z.string().nullable(),
        entered: z.number().int(), converted: z.number().int(), conversionRate: z.number().nullable(),
        steps: z.array(z.object({ stepId: z.string(), name: z.string(), position: z.number().int(), visits: z.number().int(), uniqueContacts: z.number().int(), dropOffFromPrevious: z.number().nullable() })),
      }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const f = need(r.funnels, input.funnelId, 'funnelId')
        const where = ['e.workspace_id = ?', 'e.funnel_id = ?']
        const params: Array<string> = [ctx.workspace.id, f.id]
        if (input.from) { where.push('e.occurred_at >= ?'); params.push(input.from) }
        if (input.to) { where.push('e.occurred_at <= ?'); params.push(input.to) }
        const rows = ctx.storage.all<{ stepId: string; visits: number; uniqueContacts: number }>(
          `SELECT e.step_id AS stepId, COUNT(*) AS visits, COUNT(DISTINCT e.contact_id) AS uniqueContacts FROM funnel_events e WHERE ${where.join(' AND ')} GROUP BY e.step_id`, ...params)
        const by = new Map(rows.map((x) => [x.stepId, x]))
        const stats: StepStat[] = stepsOf(r, f.id).map((s) => ({ stepId: s.id, name: s.name, position: s.position, visits: by.get(s.id)?.visits ?? 0, uniqueContacts: by.get(s.id)?.uniqueContacts ?? 0 }))
        const m = funnelMetrics(stats, f.goalStepId)
        return { funnelId: f.id, goalStepId: f.goalStepId, goalLabel: f.goalLabel, entered: m.entered, converted: m.converted, conversionRate: m.conversionRate, steps: m.steps }
      },
    }),
  ],
})

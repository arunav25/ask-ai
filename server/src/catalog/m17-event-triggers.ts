import { z } from 'zod'
import { TRIGGER_EVENT_TYPES } from '../domain/types.js'
import type { EventTrigger, TriggerFiring, Workflow } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import {
  LIMITS, assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, newId, nowIso, page, pageInput,
  queryPage, rangeInput, repos, writeJson,
} from './_shared/core.js'
import { EVENT_FIELDS, type ConditionTree, conditionTree, evaluateConditions, leavesOf } from './_shared/rules.js'

const eventType = z.enum(TRIGGER_EVENT_TYPES)
const summary = z.object({ id: z.string(), name: z.string(), eventType, enabled: z.boolean(), workflowId: z.string().nullable(), version: z.number().int() })
const toSummary = (t: EventTrigger) => ({ id: t.id, name: t.name, eventType: t.eventType, enabled: t.enabled, workflowId: t.workflowId, version: t.version })
const conditionsOut = z.record(z.string(), z.unknown())
const treeOf = (t: EventTrigger): ConditionTree => JSON.parse(t.conditions) as ConditionTree

/** Fields used by a tree that the event type does not provide. */
const foreignFields = (tree: ConditionTree, type: EventTrigger['eventType']): string[] => {
  const allowed = EVENT_FIELDS[type] ?? []
  return [...new Set(leavesOf(tree).map((l) => l.field).filter((f) => !allowed.includes(f)))]
}

const createTrigger = defineAction({
  id: 'M17.A01', moduleId: 'M17', name: 'Create event trigger',
  description: 'Create a disabled trigger for an event type, optionally bound to a workflow.',
  input: z.object({ name: z.string().trim().min(1).max(120), eventType, workflowId: id.optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        if (i.workflowId) must(r.workflows, i.workflowId, 'workflow')
        return toSummary(r.triggers.insert({ name: i.name, eventType: i.eventType, conditions: '{}', workflowId: i.workflowId ?? null, enabled: false }))
      }),
    ),
})

const getTrigger = defineAction({
  id: 'M17.A02', moduleId: 'M17', name: 'Get trigger configuration',
  description: 'Get a trigger with its conditions and the bound workflow.',
  input: z.object({ triggerId: id }).strict(),
  output: summary.extend({ conditions: conditionsOut, workflow: z.object({ id: z.string(), name: z.string(), status: z.string() }).nullable() }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const t = must(r.triggers, i.triggerId, 'trigger')
    const w = t.workflowId ? r.workflows.get(t.workflowId) : undefined
    return { ...toSummary(t), conditions: treeOf(t) as Record<string, unknown>, workflow: w ? { id: w.id, name: w.name, status: w.status } : null }
  },
})

const listTriggers = defineAction({
  id: 'M17.A03', moduleId: 'M17', name: 'List event triggers',
  description: 'List triggers by event type, enabled flag or bound workflow. Empty result is an empty list.',
  input: z.object({ eventType: eventType.optional(), enabled: z.boolean().optional(), workflowId: id.optional(), ...pageInput }).strict(),
  output: envelope(summary),
  effects: ['read'],
  execute: async (i, ctx) => {
    const { rows, total } = queryPage<EventTrigger>(
      ctx, 'event_triggers',
      [i.eventType ? ['event_type = ?', i.eventType] : undefined, i.enabled !== undefined ? ['enabled = ?', i.enabled ? 1 : 0] : undefined, i.workflowId ? ['workflow_id = ?', i.workflowId] : undefined],
      'name, id', i, ['enabled'],
    )
    return page(rows.map(toSummary), total, i)
  },
})

const setEventType = defineAction({
  id: 'M17.A04', moduleId: 'M17', name: 'Set trigger event type',
  description: 'Change the event type of a disabled trigger. Existing conditions must fit the new type.',
  input: z.object({ triggerId: id, eventType, expectedVersion }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        if (t.enabled) fail('invalid_state', 'trigger is enabled; disable it before changing the event type.', { entity: 'trigger', current: 'enabled', attempted: 'set event type' })
        checkVersion(t, i.expectedVersion, 'trigger')
        const bad = foreignFields(treeOf(t), i.eventType)
        if (bad.length) fail('validation_failed', 'Existing conditions use fields that the new event type does not provide.', { fields: bad })
        return toSummary(r.triggers.update(t.id, i.expectedVersion, { eventType: i.eventType }))
      }),
    ),
})

const updateConditions = defineAction({
  id: 'M17.A05', moduleId: 'M17', name: 'Update trigger conditions',
  description: 'Replace the condition tree of a trigger. An empty tree matches every event.',
  input: z.object({ triggerId: id, conditions: conditionTree, expectedVersion }).strict(),
  output: summary.extend({ conditions: conditionsOut }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        checkVersion(t, i.expectedVersion, 'trigger')
        const leaves = leavesOf(i.conditions)
        if (leaves.length > LIMITS.conditionLeaves) fail('limit_exceeded', 'Too many conditions.', { limit: LIMITS.conditionLeaves, got: leaves.length })
        const bad = foreignFields(i.conditions, t.eventType)
        if (bad.length) fail('validation_failed', `These fields do not apply to ${t.eventType} events.`, { fields: bad, allowed: EVENT_FIELDS[t.eventType] })
        const u = r.triggers.update(t.id, i.expectedVersion, { conditions: writeJson(i.conditions) })
        return { ...toSummary(u), conditions: treeOf(u) as Record<string, unknown> }
      }),
    ),
})

const bind = defineAction({
  id: 'M17.A06', moduleId: 'M17', name: 'Bind trigger to workflow',
  description: 'Bind a trigger to a workflow. An enabled trigger needs a published workflow.',
  input: z.object({ triggerId: id, workflowId: id, expectedVersion }).strict(),
  output: summary.extend({ workflowStatus: z.string() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        const w = must(r.workflows, i.workflowId, 'workflow')
        checkVersion(t, i.expectedVersion, 'trigger')
        if (t.enabled && w.status !== 'published') fail('invalid_state', 'An enabled trigger can only be bound to a published workflow.', { entity: 'workflow', current: w.status, attempted: 'bind enabled trigger' })
        return { ...toSummary(r.triggers.update(t.id, i.expectedVersion, { workflowId: w.id })), workflowStatus: w.status }
      }),
    ),
})

const enable = defineAction({
  id: 'M17.A07', moduleId: 'M17', name: 'Enable trigger',
  description: 'Enable a trigger bound to a published workflow so matching events start runs. Needs confirmation.',
  input: z.object({ triggerId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        assertTransition('trigger', t.enabled ? 'enabled' : 'disabled', ['disabled'], 'enable')
        checkVersion(t, i.expectedVersion, 'trigger')
        const w: Workflow | undefined = t.workflowId ? r.workflows.get(t.workflowId) : undefined
        if (!w) fail('precondition_failed', 'The trigger has no workflow.', { missing: ['workflow'] })
        if (w.status !== 'published') fail('precondition_failed', 'The bound workflow is not published.', { missing: ['published_workflow'], workflowStatus: w.status })
        return toSummary(r.triggers.update(t.id, t.version, { enabled: true }))
      }),
    ),
})

const disable = defineAction({
  id: 'M17.A08', moduleId: 'M17', name: 'Disable trigger',
  description: 'Disable an enabled trigger so events no longer start runs.',
  input: z.object({ triggerId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        assertTransition('trigger', t.enabled ? 'enabled' : 'disabled', ['enabled'], 'disable')
        checkVersion(t, i.expectedVersion, 'trigger')
        return toSummary(r.triggers.update(t.id, t.version, { enabled: false }))
      }),
    ),
})

const sample = z
  .record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()]))
  .refine((e) => Object.keys(e).length <= LIMITS.sampleEventKeys, { message: `At most ${LIMITS.sampleEventKeys} keys.` })
  .refine((e) => JSON.stringify(e).length <= LIMITS.sampleEventBytes, { message: 'The sample event is too large.' })

const testTrigger = defineAction({
  id: 'M17.A09', moduleId: 'M17', name: 'Test trigger with sample event',
  description: 'Evaluate a sample event against the trigger conditions and record a simulated firing. Runs nothing.',
  input: z.object({ triggerId: id, sampleEvent: sample }).strict(),
  output: z.object({
    matched: z.boolean(), failed: z.array(z.object({ field: z.string(), op: z.string() })), firingId: z.string(),
    wouldRunWorkflowId: z.string().nullable(), workflowStatus: z.string().nullable(),
  }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.triggers, i.triggerId, 'trigger')
        const result = evaluateConditions(treeOf(t), i.sampleEvent)
        const w = t.workflowId ? r.workflows.get(t.workflowId) : undefined
        const firing = r.triggerFirings.insert({
          id: newId('tfire'), triggerId: t.id, eventType: t.eventType, payload: writeJson(i.sampleEvent), matched: result.matched, simulated: true, firedAt: nowIso(ctx),
        })
        const runs = result.matched && t.enabled && w?.status === 'published'
        return { matched: result.matched, failed: result.failed, firingId: firing.id, wouldRunWorkflowId: runs && w ? w.id : null, workflowStatus: w?.status ?? null }
      }),
    ),
})

const firingOut = z.object({ id: z.string(), eventType: eventType, matched: z.boolean(), simulated: z.boolean(), firedAt: z.string(), payload: conditionsOut })
const firings = defineAction({
  id: 'M17.A10', moduleId: 'M17', name: 'Get trigger firing history',
  description: 'List recorded firings of a trigger, newest first, by match result or time window.',
  input: z.object({ triggerId: id, matched: z.boolean().optional(), ...rangeInput, ...pageInput }).strict(),
  output: envelope(firingOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    must(repos(ctx).triggers, i.triggerId, 'trigger')
    const { rows, total } = queryPage<TriggerFiring>(
      ctx, 'trigger_firings',
      [['trigger_id = ?', i.triggerId], i.matched !== undefined ? ['matched = ?', i.matched ? 1 : 0] : undefined, i.from ? ['fired_at >= ?', i.from] : undefined, i.to ? ['fired_at < ?', i.to] : undefined],
      'fired_at DESC, id', i, ['matched', 'simulated'],
    )
    return page(rows.map((f) => ({ id: f.id, eventType: f.eventType, matched: f.matched, simulated: f.simulated, firedAt: f.firedAt, payload: JSON.parse(f.payload) as Record<string, unknown> })), total, i)
  },
})

export default defineModule({
  id: 'M17',
  name: 'Event Triggers',
  description: 'Connect incoming events to workflow execution.',
  actions: [createTrigger, getTrigger, listTriggers, setEventType, updateConditions, bind, enable, disable, testTrigger, firings],
})

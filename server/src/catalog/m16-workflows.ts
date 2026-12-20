import { z } from 'zod'
import type { Workflow, WorkflowStep } from '../domain/types.js'
import { WORKFLOW_STATUSES, WORKFLOW_STEP_TYPES } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import {
  LIMITS, assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, openSlot,
  page, pageInput, queryPage, rangeInput, renumber, repos, writeJson,
} from './_shared/core.js'
import { STEP_CONFIG, type WorkflowIssue, validateWorkflow } from './_shared/rules.js'

const status = z.enum(WORKFLOW_STATUSES)
const stepType = z.enum(WORKFLOW_STEP_TYPES)
const config = z.record(z.string(), z.unknown())

const summary = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), status, version: z.number().int(), publishedAt: z.string().nullable() })
const toSummary = (w: Workflow) => ({ id: w.id, name: w.name, description: w.description, status: w.status, version: w.version, publishedAt: w.publishedAt })

const stepOut = z.object({ id: z.string(), position: z.number().int(), type: stepType, config, version: z.number().int() })
const toStep = (s: WorkflowStep) => ({ id: s.id, position: s.position, type: s.type, config: JSON.parse(s.config) as Record<string, unknown>, version: s.version })

const issueOut = z.object({ code: z.string(), stepId: z.string().optional(), position: z.number().int().optional(), message: z.string() })

function parseConfig(type: WorkflowStep['type'], cfg: Record<string, unknown>): string {
  const parsed = STEP_CONFIG[type].safeParse(cfg)
  if (!parsed.success) {
    fail('validation_failed', `The config does not match step type ${type}.`, {
      fieldErrors: parsed.error.issues.map((i) => ({ key: ['config', ...i.path].join('.'), code: i.code, message: i.message })),
    })
  }
  return writeJson(parsed.data)
}

function issuesFor(ctx: Parameters<typeof repos>[0], workflowId: string): WorkflowIssue[] {
  const r = repos(ctx)
  const steps = r.workflowSteps.list({ where: { workflowId }, orderBy: 'position' })
  return validateWorkflow(steps, (tid) => r.templates.get(tid) !== undefined)
}

/** Steps of a workflow that is live cannot be edited. Pause it first. */
const requireEditable = (w: Workflow): void => assertTransition('workflow', w.status, ['draft', 'paused'], 'edit steps')

const createWorkflow = defineAction({
  id: 'M16.A01', moduleId: 'M16', name: 'Create workflow',
  description: 'Create an empty draft workflow with a unique name.',
  input: z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(500).optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() => toSummary(repos(ctx).workflows.insert({ name: i.name, description: i.description ?? null, status: 'draft', publishedAt: null }))),
})

const getWorkflow = defineAction({
  id: 'M16.A02', moduleId: 'M16', name: 'Get workflow definition',
  description: 'Get a workflow with its ordered steps.',
  input: z.object({ workflowId: id }).strict(),
  output: summary.extend({ steps: z.array(stepOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const w = must(r.workflows, i.workflowId, 'workflow')
    return { ...toSummary(w), steps: r.workflowSteps.list({ where: { workflowId: w.id }, orderBy: 'position' }).map(toStep) }
  },
})

const listWorkflows = defineAction({
  id: 'M16.A03', moduleId: 'M16', name: 'List workflows',
  description: 'List workflows, optionally by status or name text. Empty result is an empty list.',
  input: z.object({ status: status.optional(), nameContains: z.string().min(1).max(60).optional(), ...pageInput }).strict(),
  output: envelope(summary),
  effects: ['read'],
  execute: async (i, ctx) => {
    const { rows, total } = queryPage<Workflow>(
      ctx, 'workflows',
      [i.status ? ['status = ?', i.status] : undefined, i.nameContains ? ["name LIKE ? ESCAPE '\\'", `%${i.nameContains.replace(/[\\%_]/g, '\\$&')}%`] : undefined],
      'name, id', i,
    )
    return page(rows.map(toSummary), total, i)
  },
})

const addStep = defineAction({
  id: 'M16.A04', moduleId: 'M16', name: 'Add workflow step',
  description: 'Insert a step into a draft or paused workflow. Config depends on the step type.',
  input: z.object({ workflowId: id, type: stepType, config, position: z.number().int().min(1).max(LIMITS.stepsPerParent).optional() }).strict(),
  output: stepOut.extend({ stepCount: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const w = must(r.workflows, i.workflowId, 'workflow')
        requireEditable(w)
        const cfg = parseConfig(i.type, i.config)
        if (r.workflowSteps.count({ workflowId: w.id }) >= LIMITS.stepsPerParent) fail('limit_exceeded', 'The workflow has too many steps.', { limit: LIMITS.stepsPerParent })
        const position = openSlot(ctx, 'workflow_steps', 'workflow_id', w.id, i.position)
        const row = r.workflowSteps.insert({ workflowId: w.id, position, type: i.type, config: cfg })
        return { ...toStep(row), stepCount: r.workflowSteps.count({ workflowId: w.id }) }
      }),
    ),
})

const updateStep = defineAction({
  id: 'M16.A05', moduleId: 'M16', name: 'Update workflow step',
  description: 'Change the type or config of a step in a draft or paused workflow. Needs the step version.',
  input: z.object({ workflowId: id, stepId: id, expectedVersion, type: stepType.optional(), config: config.optional() }).strict()
    .refine((v) => v.type !== undefined || v.config !== undefined, { message: 'Give a type or a config.', path: ['config'] }),
  output: stepOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const w = must(r.workflows, i.workflowId, 'workflow')
        const s = must(r.workflowSteps, i.stepId, 'workflow step')
        if (s.workflowId !== w.id) fail('not_found', 'workflow step not found.', { entity: 'workflow step', id: i.stepId })
        requireEditable(w)
        checkVersion(s, i.expectedVersion, 'workflow step')
        const type = i.type ?? s.type
        const cfg = parseConfig(type, i.config ?? (i.type ? {} : (JSON.parse(s.config) as Record<string, unknown>)))
        return toStep(r.workflowSteps.update(s.id, i.expectedVersion, { type, config: cfg }))
      }),
    ),
})

const removeStep = defineAction({
  id: 'M16.A06', moduleId: 'M16', name: 'Remove workflow step',
  description: 'Delete a step from a draft or paused workflow and close the position gap. Cannot be undone.',
  input: z.object({ workflowId: id, stepId: id, expectedVersion }).strict(),
  output: z.object({ removed: z.string(), remainingSteps: z.number().int() }),
  effects: ['destructive'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const w = must(r.workflows, i.workflowId, 'workflow')
        const s = must(r.workflowSteps, i.stepId, 'workflow step')
        if (s.workflowId !== w.id) fail('not_found', 'workflow step not found.', { entity: 'workflow step', id: i.stepId })
        requireEditable(w)
        checkVersion(s, i.expectedVersion, 'workflow step')
        ctx.storage.run('DELETE FROM workflow_steps WHERE id = ? AND workspace_id = ?', s.id, ctx.workspace.id)
        renumber(ctx, 'workflow_steps', 'workflow_id', w.id)
        return { removed: s.id, remainingSteps: r.workflowSteps.count({ workflowId: w.id }) }
      }),
    ),
})

const validate = defineAction({
  id: 'M16.A07', moduleId: 'M16', name: 'Validate workflow',
  description: 'Check a workflow for missing steps, bad config, unknown templates and bad jumps. Changes nothing.',
  input: z.object({ workflowId: id }).strict(),
  output: z.object({ valid: z.boolean(), issues: z.array(issueOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    must(repos(ctx).workflows, i.workflowId, 'workflow')
    const issues = issuesFor(ctx, i.workflowId)
    return { valid: issues.length === 0, issues }
  },
})

const publish = defineAction({
  id: 'M16.A08', moduleId: 'M16', name: 'Publish workflow',
  description: 'Make a valid draft or paused workflow live so triggers can run it. Needs confirmation.',
  input: z.object({ workflowId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const w = must(r.workflows, i.workflowId, 'workflow')
        assertTransition('workflow', w.status, ['draft', 'paused'], 'publish')
        checkVersion(w, i.expectedVersion, 'workflow')
        const issues = issuesFor(ctx, w.id)
        if (issues.length) fail('precondition_failed', 'The workflow is not valid and cannot be published.', { issues })
        return toSummary(r.workflows.update(w.id, w.version, { status: 'published', publishedAt: nowIso(ctx) }))
      }),
    ),
})

const pause = defineAction({
  id: 'M16.A09', moduleId: 'M16', name: 'Pause workflow',
  description: 'Pause a published workflow. Bound triggers stay bound but start no new runs.',
  input: z.object({ workflowId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary.extend({ enabledTriggers: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const w = must(r.workflows, i.workflowId, 'workflow')
        assertTransition('workflow', w.status, ['published'], 'pause')
        checkVersion(w, i.expectedVersion, 'workflow')
        const updated = r.workflows.update(w.id, w.version, { status: 'paused' })
        return { ...toSummary(updated), enabledTriggers: r.triggers.count({ workflowId: w.id, enabled: true }) }
      }),
    ),
})

const execOut = z.object({
  id: z.string(), status: z.enum(['running', 'completed', 'failed']), triggerId: z.string().nullable(), contactId: z.string().nullable(),
  startedAt: z.string(), finishedAt: z.string().nullable(), error: z.string().nullable(),
})
const history = defineAction({
  id: 'M16.A10', moduleId: 'M16', name: 'Get workflow execution history',
  description: 'List past runs of a workflow, newest first, by status or time window.',
  input: z.object({ workflowId: id, status: z.enum(['running', 'completed', 'failed']).optional(), ...rangeInput, ...pageInput }).strict(),
  output: envelope(execOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    must(repos(ctx).workflows, i.workflowId, 'workflow')
    const { rows, total } = queryPage<z.infer<typeof execOut>>(
      ctx, 'workflow_executions',
      [['workflow_id = ?', i.workflowId], i.status ? ['status = ?', i.status] : undefined, i.from ? ['started_at >= ?', i.from] : undefined, i.to ? ['started_at < ?', i.to] : undefined],
      'started_at DESC, id', i,
    )
    return page(rows.map((e) => ({ id: e.id, status: e.status, triggerId: e.triggerId, contactId: e.contactId, startedAt: e.startedAt, finishedAt: e.finishedAt, error: e.error })), total, i)
  },
})


export default defineModule({
  id: 'M16',
  name: 'Workflows',
  description: 'Build and operate multi-step automations.',
  actions: [createWorkflow, getWorkflow, listWorkflows, addStep, updateStep, removeStep, validate, publish, pause, history],
})

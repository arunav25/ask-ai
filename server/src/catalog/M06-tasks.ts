import { z } from 'zod'
import { TASK_PRIORITIES, TASK_STATUSES, type Task } from '../domain/types.js'
import { type ScopeHint, defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { expectedVersion, idSchema, isoDate, longText, pageInput, pageOutput, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'
import type { SqlValue } from '../storage/db.js'

const priority = z.enum(TASK_PRIORITIES)
const status = z.enum(TASK_STATUSES)

const taskOut = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    status,
    priority,
    ownerId: z.string().nullable(),
    contactId: z.string().nullable(),
    leadId: z.string().nullable(),
    dueDate: z.string().nullable(),
    completedAt: z.string().nullable(),
    version: z.number().int(),
  })
  .strict()

const toOut = (t: Task): z.output<typeof taskOut> => ({
  id: t.id,
  title: t.title,
  description: t.description,
  status: t.status,
  priority: t.priority,
  ownerId: t.ownerId,
  contactId: t.contactId,
  leadId: t.leadId,
  dueDate: t.dueDate,
  completedAt: t.completedAt,
  version: t.version,
})

const taskSummary = z
  .object({ id: z.string(), title: z.string(), status, priority, dueDate: z.string().nullable(), version: z.number().int() })
  .strict()

const MOD = 'M06'
const idIn = { taskId: idSchema }
const NOT_FOUND = 'Task'

function getTask(s: Scope, id: string): Task {
  return mustFind(s.repos.tasks, id, NOT_FOUND)
}

/** Owners must be active users of the workspace. */
function checkOwner(s: Scope, ownerId: string): void {
  const u = s.repos.users.get(ownerId)
  if (!u) fail('invalid_reference', `User does not exist (id: ${ownerId})`)
  if (!u.active) fail('invalid_state', `User is not active (id: ${ownerId})`)
}

function log(s: Scope, t: Task, kind: string, summary: string): void {
  logActivity(s, { kind, entityType: 'task', entityId: t.id, contactId: t.contactId, summary })
}

/** Shared shape for the single-field update actions. */
/** Lets the agent preview and recheck the tasks of a bulk change. */
const taskScope = (matches?: (t: { status: string }) => boolean): ScopeHint => ({
  noun: 'tasks',
  // Tasks change by taskId. ownerId and the like are values to set, not records.
  targets: (i: { taskId: string }) => [i.taskId],
  describe: {
    readActionId: 'M06.A02',
    readInput: (id) => ({ taskId: id }),
    label: (t: { title: string; status: string; dueDate?: string | null }) => `${t.title} (${t.status}${t.dueDate ? `, due ${t.dueDate}` : ''})`,
    ...(matches ? { matches } : {}),
  },
})

function update<K extends z.ZodRawShape>(
  a: { id: string; name: string; description: string; fields: K; effects?: readonly ('write' | 'destructive')[]; scope?: ScopeHint },
  apply: (s: Scope, t: Task, input: z.output<z.ZodObject<K>>) => Partial<Task>,
) {
  return defineAction({
    id: a.id,
    moduleId: MOD,
    name: a.name,
    description: a.description,
    input: z.object({ ...idIn, ...a.fields, expectedVersion }).strict(),
    output: taskOut,
    effects: a.effects ?? ['write'],
    scope: a.scope ?? taskScope(),
    execute: (raw, ctx) =>
      write(ctx, (s) => {
        const input = raw as unknown as { taskId: string; expectedVersion?: number }
        const t = getTask(s, input.taskId)
        const patch = apply(s, t, raw as unknown as z.output<z.ZodObject<K>>)
        return toOut(updateRow(s.repos.tasks, t, input.expectedVersion, patch))
      }),
  })
}

export default defineModule({
  id: MOD,
  name: 'Tasks',
  description: 'Follow-up tasks for contacts and leads: create, find, assign, schedule, complete, reopen and cancel.',
  actions: [
    defineAction({
      id: 'M06.A01',
      moduleId: MOD,
      name: 'Create task',
      description:
        'Creates a task, optionally linked to a contact or lead. Use when: adding a follow-up, reminding a rep, scheduling a call. Returns: the task and whether it was newly created (same idempotencyKey returns the existing task).',
      input: z
        .object({
          title: shortText,
          description: longText.optional(),
          contactId: idSchema.optional(),
          leadId: idSchema.optional(),
          ownerId: idSchema.optional(),
          dueDate: isoDate.optional(),
          priority: priority.default('normal'),
          idempotencyKey: z.string().min(1).max(100).optional(),
        })
        .strict(),
      output: taskOut.extend({ created: z.boolean() }).strict(),
      effects: ['write'],
      verify: { readActionId: 'M06.A02', readInput: (o: { id: string }) => ({ taskId: o.id }), compare: ['title', 'leadId', 'ownerId'] },
      execute: (input, ctx) =>
        write(ctx, (s) => {
          if (input.idempotencyKey) {
            const existing = s.repos.tasks.findByIdempotencyKey(input.idempotencyKey)
            if (existing) return { ...toOut(existing), created: false }
          }
          if (input.contactId && !s.repos.contacts.get(input.contactId)) fail('invalid_reference', `Contact does not exist (id: ${input.contactId})`)
          if (input.leadId && !s.repos.leads.get(input.leadId)) fail('invalid_reference', `Lead does not exist (id: ${input.leadId})`)
          if (input.ownerId) checkOwner(s, input.ownerId)
          const t = s.repos.tasks.insert({
            id: s.newId('task'),
            title: input.title,
            description: input.description ?? null,
            leadId: input.leadId ?? null,
            contactId: input.contactId ?? null,
            ownerId: input.ownerId ?? null,
            dueDate: input.dueDate ?? null,
            status: 'open',
            priority: input.priority,
            completedAt: null,
            idempotencyKey: input.idempotencyKey ?? null,
          })
          log(s, t, 'task.created', 'Task created')
          return { ...toOut(t), created: true }
        }),
    }),
    defineAction({
      id: 'M06.A02',
      moduleId: MOD,
      name: 'Get task details',
      description: 'Reads one task. Use when: opening a task, checking its status or due date. Returns: the full task with version.',
      input: z.object(idIn).strict(),
      output: taskOut,
      effects: ['read'],
      execute: (input, ctx) => read(ctx, (s) => toOut(getTask(s, input.taskId))),
    }),
    defineAction({
      id: 'M06.A03',
      moduleId: MOD,
      name: 'Search tasks',
      description:
        'Finds tasks by text, status, priority, owner, contact or due date range. Use when: listing overdue tasks, a rep workload, a contact follow-ups. Returns: a page of task summaries ordered by due date.',
      input: z
        .object({
          query: z.string().trim().min(1).max(200).optional(),
          status: status.optional(),
          priority: priority.optional(),
          ownerId: idSchema.optional(),
          contactId: idSchema.optional(),
          dueFrom: isoDate.optional(),
          dueTo: isoDate.optional(),
          ...pageInput,
        })
        .strict(),
      output: pageOutput(taskSummary),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          const w = ['workspace_id = ?']
          const p: SqlValue[] = [s.ws]
          const eq = (col: string, v: string | undefined) => {
            if (v !== undefined) {
              w.push(`${col} = ?`)
              p.push(v)
            }
          }
          eq('status', input.status)
          eq('priority', input.priority)
          eq('owner_id', input.ownerId)
          eq('contact_id', input.contactId)
          if (input.query) {
            w.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')")
            p.push(likeContains(input.query), likeContains(input.query))
          }
          if (input.dueFrom) {
            w.push('due_date >= ?')
            p.push(input.dueFrom)
          }
          if (input.dueTo) {
            w.push('due_date <= ?')
            p.push(input.dueTo)
          }
          return paginate(
            s,
            {
              select: 'id, title, status, priority, due_date, version',
              from: 'tasks',
              where: w.join(' AND '),
              params: p,
              order: 'due_date IS NULL, due_date, id',
              map: (r) => ({
                id: r.id as string,
                title: r.title as string,
                status: r.status as Task['status'],
                priority: r.priority as Task['priority'],
                dueDate: r.due_date as string | null,
                version: r.version as number,
              }),
            },
            input,
          )
        }),
    }),
    update({
      id: 'M06.A04',
      name: 'Update task description',
      description: 'Sets or clears the task description. Use when: adding details to a task, fixing its notes. Returns: the updated task.',
      fields: { description: longText.nullable() },
    }, (_s, _t, i) => ({ description: i.description })),
    update({
      id: 'M06.A05',
      name: 'Assign task owner',
      description: 'Assigns the task to an active user, or clears the owner. Use when: handing a task to a rep, unassigning. Returns: the updated task.',
      fields: { ownerId: idSchema.nullable() },
    }, (s, _t, i) => {
      if (i.ownerId) checkOwner(s, i.ownerId)
      return { ownerId: i.ownerId }
    }),
    update({
      id: 'M06.A06',
      name: 'Set task due date',
      description: 'Sets or clears the due date (YYYY-MM-DD). Use when: rescheduling a task, removing a deadline. Returns: the updated task.',
      fields: { dueDate: isoDate.nullable() },
    }, (_s, _t, i) => ({ dueDate: i.dueDate })),
    update({
      id: 'M06.A07',
      name: 'Set task priority',
      description: 'Sets the task priority (low, normal, high, urgent). Use when: escalating or deprioritising a task. Returns: the updated task.',
      fields: { priority },
    }, (_s, _t, i) => ({ priority: i.priority })),
    update({
      id: 'M06.A08',
      name: 'Mark task complete',
      description: 'Marks an open task done and records the completion time. Use when: finishing a follow-up. Returns: the completed task. Fails if the task is not open.',
      fields: {},
    }, (s, t) => {
      if (t.status !== 'open') fail('invalid_state', `Task is ${t.status}, only open tasks can be completed (id: ${t.id})`)
      log(s, t, 'task.completed', 'Task completed')
      return { status: 'done', completedAt: s.now() }
    }),
    update({
      id: 'M06.A09',
      name: 'Reopen task',
      description: 'Reopens a done or cancelled task and clears its completion time. Use when: work resumes on a closed task. Returns: the reopened task.',
      fields: {},
    }, (s, t) => {
      if (t.status === 'open') fail('invalid_state', `Task is already open (id: ${t.id})`)
      log(s, t, 'task.reopened', 'Task reopened')
      return { status: 'open', completedAt: null }
    }),
    update({
      id: 'M06.A10',
      name: 'Cancel task',
      description: 'Cancels an open task. Use when: a follow-up is no longer needed. Returns: the cancelled task. It can be reopened later.',
      fields: {},
      effects: ['destructive'],
      scope: taskScope((t) => t.status === 'open'),
    }, (s, t) => {
      if (t.status !== 'open') fail('invalid_state', `Task is ${t.status}, only open tasks can be cancelled (id: ${t.id})`)
      log(s, t, 'task.cancelled', 'Task cancelled')
      return { status: 'cancelled' }
    }),
  ],
})

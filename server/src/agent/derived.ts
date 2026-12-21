import { z } from 'zod'
import { isoDate } from '../catalog/_shared/schemas.js'
import { type ExpandResult, type RepMember, expandAssignment, repCandidatesOf } from '../domain/assignment.js'
import { POLICY } from '../domain/policy.js'
import { taskKey } from './planFrame.js'
import { FAN_OUT_ID, type PlanStep } from './types.js'

export { FAN_OUT_ID }

/** The derived step of J4: assign an audience to reps in code and create one linked task per lead. */
export const FAN_OUT_NAME = 'Assign leads and create tasks'

const ref = z.object({ $ref: z.string() }).strict()
/** The template has a title and a due date only. Any other key, such as an owner, is dropped and never read. */
export const fanOutInput = z.object({
  audience: ref,
  total: ref.optional(),
  reps: ref,
  task: z.object({ title: z.string().trim().min(1).max(200), dueDate: isoDate.optional() }),
})

/** What code decided. It is stored in the held plan, so approval runs exactly this. */
export interface FanOutRecord extends ExpandResult {
  audienceTotal: number
  task: { title: string; dueDate?: string }
}

export const FAN_OUT_PROMPT = `${FAN_OUT_ID} ${FAN_OUT_NAME} [write] - Assigns a lead audience to reps and creates one follow-up task per lead. Use when: the user wants leads assigned to reps and tasks created. Code picks every rep: never name a rep or a lead.
  args: {audience:{"$ref":"<search step>.items"}, total:{"$ref":"<search step>.total"}, reps:{"$ref":"<workload step>.members"}, task:{title:string, dueDate?:string}}
  Needs two read steps first: M03.A03 (search leads, facts true) and M49.A09 (team workload, teamId "${POLICY.defaultAssignTeamId}" unless the user names another team). List both in dependsOn.`

/** Offered only when the shortlist can search leads and assign or create tasks. */
export const fanOutOffered = (shortlist: ReadonlySet<string> | readonly string[]): boolean => {
  const has = (id: string) => (Array.isArray(shortlist) ? shortlist.includes(id) : (shortlist as ReadonlySet<string>).has(id))
  return has('M03.A03') && has('M49.A09') && (has('M03.A05') || has('M06.A01'))
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function expandFanOut(a: {
  step: PlanStep
  /** The step args with references resolved. */
  args: unknown
  exclusions: ReadonlySet<string>
  conversationId: string
}): { ok: true; record: FanOutRecord; children: PlanStep[] } | { ok: false; reason: string } {
  const bad = { ok: false as const, reason: 'The leads or the reps could not be read in the expected form. Nothing was changed.' }
  if (!isObj(a.args)) return bad
  const task = fanOutInput.shape.task.safeParse(a.args.task)
  if (!task.success || !Array.isArray(a.args.audience) || !Array.isArray(a.args.reps)) return bad
  const audience: Array<{ id: string; version: number; ownerId: string | null }> = []
  for (const l of a.args.audience) {
    if (!isObj(l) || typeof l.id !== 'string' || typeof l.version !== 'number') return bad
    audience.push({ id: l.id, version: l.version, ownerId: typeof l.ownerId === 'string' ? l.ownerId : null })
  }
  const members: RepMember[] = []
  for (const m of a.args.reps) {
    if (!isObj(m) || typeof m.userId !== 'string' || typeof m.openTasks !== 'number') return bad
    members.push({ userId: m.userId, userActive: m.userActive === true, memberActive: m.memberActive === true, availableToday: m.availableToday === true, onTimeOff: m.onTimeOff === true, openTasks: m.openTasks })
  }
  const total = typeof a.args.total === 'number' ? a.args.total : audience.length
  const res = expandAssignment({ audience, audienceTotal: total, reps: repCandidatesOf(members), exclusions: a.exclusions })
  const record: FanOutRecord = { ...res, audienceTotal: total, task: task.data }
  const children = res.assignments.flatMap((x, i): PlanStep[] => [
    { id: `${a.step.id}_a${i}`, actionId: 'M03.A05', args: { leadId: x.leadId, ownerId: x.ownerId, expectedVersion: x.leadVersion }, dependsOn: [], group: x.leadId, scopeTarget: [`M03:${x.leadId}`] },
    {
      id: `${a.step.id}_t${i}`,
      actionId: 'M06.A01',
      args: { title: task.data.title, leadId: x.leadId, ownerId: x.ownerId, ...(task.data.dueDate ? { dueDate: task.data.dueDate } : {}), idempotencyKey: taskKey(a.conversationId, x.leadId) },
      dependsOn: [`${a.step.id}_a${i}`],
      group: x.leadId,
      scopeTarget: [`M03:${x.leadId}`],
    },
  ])
  return { ok: true, record, children }
}

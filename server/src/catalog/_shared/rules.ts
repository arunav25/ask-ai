import { z } from 'zod'
import type { FormField, SurveyQuestion, WorkflowStep } from '../../domain/types.js'
import { id } from './core.js'

// ---- Trigger conditions (pure) ----
const scalar = z.union([z.string().max(100), z.number(), z.boolean()])
export const leaf = z
  .object({
    field: z.string().min(1).max(40),
    op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'exists']),
    value: z.union([scalar, z.array(z.union([z.string().max(100), z.number()])).max(20)]).optional(),
  })
  .strict()
export const conditionTree = z
  .object({
    all: z.array(z.union([leaf, z.object({ any: z.array(leaf).min(1).max(10) }).strict()])).max(20).optional(),
    any: z.array(z.union([leaf, z.object({ all: z.array(leaf).min(1).max(10) }).strict()])).max(20).optional(),
  })
  .strict()
export type Leaf = z.infer<typeof leaf>
export type ConditionTree = z.infer<typeof conditionTree>

/** Fields a condition may use, by event type. */
export const EVENT_FIELDS: Record<string, readonly string[]> = {
  contact_created: ['email', 'marketingOptIn', 'companyId'],
  lead_created: ['source', 'status', 'campaignId'],
  form_submitted: ['formId', 'contactId'],
  survey_completed: ['surveyId', 'score'],
  appointment_booked: ['repId', 'status'],
  invoice_overdue: ['daysOverdue', 'amountCents'],
  tag_added: ['tag'],
  reply_received: ['channel'],
}

function evalLeaf(l: Leaf, event: Record<string, unknown>): boolean {
  const actual = event[l.field]
  if (l.op === 'exists') return actual !== undefined && actual !== null
  if (actual === undefined || actual === null) return l.op === 'neq'
  const v = l.value
  switch (l.op) {
    case 'eq':
      return actual === v
    case 'neq':
      return actual !== v
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof actual !== 'number' || typeof v !== 'number') return false
      return l.op === 'gt' ? actual > v : l.op === 'gte' ? actual >= v : l.op === 'lt' ? actual < v : actual <= v
    }
    case 'contains':
      return typeof actual === 'string' && typeof v === 'string' && actual.toLowerCase().includes(v.toLowerCase())
    case 'in':
      return Array.isArray(v) && (v as unknown[]).includes(actual)
  }
}

const isGroup = (n: unknown): n is { any: Leaf[] } | { all: Leaf[] } => typeof n === 'object' && n !== null && ('any' in n || 'all' in n)

export function leavesOf(tree: ConditionTree): Leaf[] {
  const out: Leaf[] = []
  for (const n of [...(tree.all ?? []), ...(tree.any ?? [])]) {
    if (isGroup(n)) out.push(...('any' in n ? n.any : n.all))
    else out.push(n)
  }
  return out
}

/**
 * An empty tree always matches. When both `all` and `any` are present, both must hold.
 * `failed` lists the leaves that made the tree fail.
 */
export function evaluateConditions(tree: ConditionTree, event: Record<string, unknown>): { matched: boolean; failed: Array<{ field: string; op: string }> } {
  const leavesIn = (n: Leaf | { any: Leaf[] } | { all: Leaf[] }): Leaf[] => (isGroup(n) ? ('any' in n ? n.any : n.all) : [n])
  const holds = (n: Leaf | { any: Leaf[] } | { all: Leaf[] }): boolean =>
    isGroup(n) ? ('any' in n ? n.any.some((l) => evalLeaf(l, event)) : n.all.every((l) => evalLeaf(l, event))) : evalLeaf(n, event)
  const failed: Leaf[] = []
  const allNodes = tree.all ?? []
  for (const n of allNodes) if (!holds(n)) failed.push(...leavesIn(n).filter((l) => !evalLeaf(l, event)))
  const anyNodes = tree.any ?? []
  if (anyNodes.length > 0 && !anyNodes.some(holds)) failed.push(...anyNodes.flatMap(leavesIn))
  return { matched: failed.length === 0, failed: failed.map((l) => ({ field: l.field, op: l.op })) }
}

// ---- Workflow step config and validation (pure) ----
export const STEP_CONFIG = {
  send_email: z.object({ templateId: id }).strict(),
  send_sms: z.object({ templateId: id }).strict(),
  wait: z.object({ hours: z.number().int().min(1).max(720) }).strict(),
  branch: z
    .object({ field: z.string().min(1).max(40), op: z.enum(['eq', 'neq', 'gt', 'lt']), value: scalar, gotoPosition: z.number().int().min(1) })
    .strict(),
  create_task: z.object({ title: z.string().min(1).max(120), dueInDays: z.number().int().min(0).max(365).optional() }).strict(),
  update_contact: z.object({ field: z.enum(['marketingOptIn', 'ownerId']), value: scalar }).strict(),
  add_tag: z.object({ tag: z.string().min(1).max(40) }).strict(),
  webhook: z.object({ url: z.string().max(200).regex(/^https:\/\//) }).strict(),
} as const

export interface WorkflowIssue {
  code: 'no_steps' | 'missing_config' | 'bad_template_ref' | 'bad_goto' | 'backward_jump'
  stepId?: string
  position?: number
  message: string
}

export function validateWorkflow(steps: readonly WorkflowStep[], templateExists: (id: string) => boolean): WorkflowIssue[] {
  if (steps.length === 0) return [{ code: 'no_steps', message: 'The workflow has no steps.' }]
  const issues: WorkflowIssue[] = []
  for (const s of steps) {
    const where = { stepId: s.id, position: s.position }
    let cfg: unknown
    try {
      cfg = JSON.parse(s.config)
    } catch {
      cfg = null
    }
    const parsed = STEP_CONFIG[s.type].safeParse(cfg)
    if (!parsed.success) {
      issues.push({ code: 'missing_config', ...where, message: `Step ${s.position} (${s.type}) has an incomplete or invalid config.` })
      continue
    }
    const c = parsed.data as Record<string, unknown>
    if ((s.type === 'send_email' || s.type === 'send_sms') && !templateExists(c.templateId as string)) {
      issues.push({ code: 'bad_template_ref', ...where, message: `Step ${s.position} uses a template that does not exist.` })
    }
    if (s.type === 'branch') {
      const goto = c.gotoPosition as number
      if (goto <= s.position) issues.push({ code: 'backward_jump', ...where, message: `Step ${s.position} jumps backward or to itself.` })
      else if (goto > steps.length) issues.push({ code: 'bad_goto', ...where, message: `Step ${s.position} jumps to position ${goto}, which does not exist.` })
    }
  }
  return issues
}

// ---- Form and survey answers (pure) ----
export interface AnswerError {
  key: string
  code: string
  message: string
}
export const formRules = z
  .object({
    minLength: z.number().int().min(0).max(1000).optional(),
    maxLength: z.number().int().min(1).max(1000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    pattern: z.string().min(1).max(100).optional(),
  })
  .strict()
export type FormRules = z.infer<typeof formRules>
export const stringList = z.array(z.string().min(1).max(60)).max(25)

/** Allowlisted regex syntax. Rejects nested quantifiers, which can backtrack badly. */
export function safePattern(p: string): RegExp | null {
  if (!/^[\w\s[\]\-^$.*+?(){}|\\,@:/]+$/.test(p) || /\([^)]*[+*}][^)]*\)[+*{]/.test(p) || /\\[1-9]/.test(p)) return null
  try {
    return new RegExp(p)
  } catch {
    return null
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^\+?[0-9 ()-]{7,20}$/
const isDate = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s)

export function validateFormAnswers(fields: readonly FormField[], answers: Record<string, unknown>): AnswerError[] {
  const errs: AnswerError[] = []
  const byKey = new Map(fields.map((f) => [f.key, f]))
  for (const k of Object.keys(answers)) if (!byKey.has(k)) errs.push({ key: k, code: 'unknown_field', message: 'No such field.' })
  for (const f of fields) {
    const v = answers[f.key]
    if (v === undefined || v === null || v === '') {
      if (f.required) errs.push({ key: f.key, code: 'required', message: 'This field is required.' })
      continue
    }
    const rules: FormRules = f.rules ? (JSON.parse(f.rules) as FormRules) : {}
    const bad = (code: string, message: string) => errs.push({ key: f.key, code, message })
    switch (f.type) {
      case 'text':
      case 'email':
      case 'phone': {
        if (typeof v !== 'string') bad('type', 'Expected text.')
        else if (v.length > 1000) bad('max_length', 'Too long.')
        else if (f.type === 'email' && !EMAIL.test(v)) bad('format', 'Not a valid email address.')
        else if (f.type === 'phone' && !PHONE.test(v)) bad('format', 'Not a valid phone number.')
        else if (rules.minLength !== undefined && v.length < rules.minLength) bad('min_length', `At least ${rules.minLength} characters.`)
        else if (rules.maxLength !== undefined && v.length > rules.maxLength) bad('max_length', `At most ${rules.maxLength} characters.`)
        else if (rules.pattern !== undefined && !safePattern(rules.pattern)?.test(v)) bad('pattern', 'Does not match the required pattern.')
        break
      }
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) bad('type', 'Expected a number.')
        else if (rules.min !== undefined && v < rules.min) bad('min', `At least ${rules.min}.`)
        else if (rules.max !== undefined && v > rules.max) bad('max', `At most ${rules.max}.`)
        break
      case 'select':
        if (typeof v !== 'string' || !(JSON.parse(f.options ?? '[]') as string[]).includes(v)) bad('option', 'Not one of the allowed options.')
        break
      case 'checkbox':
        if (typeof v !== 'boolean') bad('type', 'Expected true or false.')
        break
      case 'date':
        if (typeof v !== 'string' || !isDate(v)) bad('format', 'Expected a date as YYYY-MM-DD.')
        break
    }
  }
  return errs
}

export const branchRules = z
  .array(
    z
      .object({
        when: z.object({ op: z.enum(['eq', 'neq', 'lt', 'lte', 'gt', 'gte']), value: z.union([z.string().max(100), z.number(), z.boolean()]) }).strict(),
        goTo: z.union([id, z.literal('end')]),
      })
      .strict(),
  )
  .max(10)
export type BranchRules = z.infer<typeof branchRules>

function ruleMatches(r: BranchRules[number], answer: unknown): boolean {
  const { op, value } = r.when
  if (op === 'eq') return answer === value
  if (op === 'neq') return answer !== value
  if (typeof answer !== 'number' || typeof value !== 'number') return false
  return op === 'lt' ? answer < value : op === 'lte' ? answer <= value : op === 'gt' ? answer > value : answer >= value
}

/** Question ids visited, in order. A matching branch rule jumps forward; otherwise the next question follows. */
export function pathThrough(qs: readonly SurveyQuestion[], answers: Record<string, unknown>): string[] {
  const ordered = [...qs].sort((a, b) => a.position - b.position)
  const path: string[] = []
  let i = 0
  while (i < ordered.length) {
    const q = ordered[i] as SurveyQuestion
    path.push(q.id)
    const a = answers[q.key]
    let next = i + 1
    if (a !== undefined && q.branching) {
      const rule = (JSON.parse(q.branching) as BranchRules).find((r) => ruleMatches(r, a))
      if (rule) next = rule.goTo === 'end' ? ordered.length : ordered.findIndex((x) => x.id === rule.goTo)
      if (next <= i) next = i + 1
    }
    i = next
  }
  return path
}

export function validateSurveyAnswers(qs: readonly SurveyQuestion[], answers: Record<string, unknown>): { errors: AnswerError[]; path: string[]; completed: boolean } {
  const errs: AnswerError[] = []
  const byKey = new Map(qs.map((q) => [q.key, q]))
  for (const k of Object.keys(answers)) if (!byKey.has(k)) errs.push({ key: k, code: 'unknown_question', message: 'No such question.' })
  const path = pathThrough(qs, answers)
  const onPath = new Set(path)
  let completed = true
  for (const q of qs) {
    const v = answers[q.key]
    if (!onPath.has(q.id)) {
      if (v !== undefined) errs.push({ key: q.key, code: 'skipped_question', message: 'This question is skipped by branching.' })
      continue
    }
    if (v === undefined || v === null) {
      completed = false
      if (q.required) errs.push({ key: q.key, code: 'required', message: 'This question is required.' })
      continue
    }
    const opts = q.options ? (JSON.parse(q.options) as string[]) : []
    const bad = (code: string, message: string) => errs.push({ key: q.key, code, message })
    switch (q.type) {
      case 'rating':
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) bad('range', 'Expected a whole number from 1 to 5.')
        break
      case 'single_choice':
        if (typeof v !== 'string' || !opts.includes(v)) bad('option', 'Not one of the allowed options.')
        break
      case 'multi_choice':
        if (!Array.isArray(v) || new Set(v).size !== v.length || v.some((x) => typeof x !== 'string' || !opts.includes(x))) bad('option', 'Expected distinct allowed options.')
        break
      case 'text':
        if (typeof v !== 'string' || v.length > 2000) bad('type', 'Expected text up to 2000 characters.')
        break
      case 'yes_no':
        if (typeof v !== 'boolean') bad('type', 'Expected true or false.')
        break
    }
  }
  return { errors: errs, path, completed }
}

export interface QuestionSummary {
  id: string
  key: string
  answered: number
  counts?: Record<string, number>
  average?: number
}

export function summarizeSurvey(qs: readonly SurveyQuestion[], responses: ReadonlyArray<Record<string, unknown>>): QuestionSummary[] {
  return [...qs]
    .sort((a, b) => a.position - b.position)
    .map((q) => {
      const vals = responses.map((r) => r[q.key]).filter((v) => v !== undefined && v !== null)
      const out: QuestionSummary = { id: q.id, key: q.key, answered: vals.length }
      if (q.type === 'text') return out
      const counts: Record<string, number> = {}
      for (const v of vals.flatMap((x) => (Array.isArray(x) ? x : [x]))) counts[String(v)] = (counts[String(v)] ?? 0) + 1
      out.counts = counts
      if (q.type === 'rating' && vals.length) out.average = Math.round((vals.reduce<number>((s, v) => s + (v as number), 0) / vals.length) * 100) / 100
      return out
    })
}

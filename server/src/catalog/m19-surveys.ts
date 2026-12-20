import { z } from 'zod'
import { QUESTION_TYPES, SURVEY_STATUSES } from '../domain/types.js'
import type { Survey, SurveyQuestion, SurveyResponse } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import {
  LIMITS, assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, openSlot, page, pageInput,
  queryPage, rangeInput, repos, writeJson,
} from './_shared/core.js'
import { type BranchRules, branchRules, summarizeSurvey, validateSurveyAnswers } from './_shared/rules.js'

const qType = z.enum(QUESTION_TYPES)
const summary = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), status: z.enum(SURVEY_STATUSES), version: z.number().int(), publishedAt: z.string().nullable(), closedAt: z.string().nullable() })
const toSummary = (s: Survey) => ({ id: s.id, name: s.name, description: s.description, status: s.status, version: s.version, publishedAt: s.publishedAt, closedAt: s.closedAt })

const questionOut = z.object({
  id: z.string(), position: z.number().int(), key: z.string(), prompt: z.string(), type: qType, required: z.boolean(),
  options: z.array(z.string()).nullable(), branching: z.array(z.record(z.string(), z.unknown())).nullable(), version: z.number().int(),
})
const toQuestion = (q: SurveyQuestion) => ({
  id: q.id, position: q.position, key: q.key, prompt: q.prompt, type: q.type, required: q.required,
  options: q.options ? (JSON.parse(q.options) as string[]) : null, branching: q.branching ? (JSON.parse(q.branching) as Array<Record<string, unknown>>) : null, version: q.version,
})

const options = z.array(z.string().min(1).max(60)).min(1).max(LIMITS.optionsPerField)
const slug = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores, starting with a letter.')
const CHOICE = ['single_choice', 'multi_choice']
const optionError = (message: string) => ({ fieldErrors: [{ key: 'options', code: 'invalid', message }] })

const draftSurvey = (s: Survey, attempted: string): void => assertTransition('survey', s.status, ['draft'], attempted)
function questionOf(ctx: Parameters<typeof repos>[0], surveyId: string, questionId: string): { survey: Survey; question: SurveyQuestion } {
  const r = repos(ctx)
  const survey = must(r.surveys, surveyId, 'survey')
  const question = must(r.surveyQuestions, questionId, 'survey question')
  if (question.surveyId !== survey.id) fail('not_found', 'survey question not found.', { entity: 'survey question', id: questionId })
  return { survey, question }
}

const createSurvey = defineAction({
  id: 'M19.A01', moduleId: 'M19', name: 'Create survey',
  description: 'Create an empty draft survey with a unique name.',
  input: z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(500).optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) => mapStorageErrors(() => toSummary(repos(ctx).surveys.insert({ name: i.name, description: i.description ?? null, status: 'draft', publishedAt: null, closedAt: null }))),
})

const getSurvey = defineAction({
  id: 'M19.A02', moduleId: 'M19', name: 'Get survey definition',
  description: 'Get a survey with its ordered questions and branching rules.',
  input: z.object({ surveyId: id }).strict(),
  output: summary.extend({ questions: z.array(questionOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const s = must(r.surveys, i.surveyId, 'survey')
    return { ...toSummary(s), questions: r.surveyQuestions.list({ where: { surveyId: s.id }, orderBy: 'position' }).map(toQuestion) }
  },
})

const listSurveys = defineAction({
  id: 'M19.A03', moduleId: 'M19', name: 'List surveys',
  description: 'List surveys with their response counts, optionally by status.',
  input: z.object({ status: z.enum(SURVEY_STATUSES).optional(), ...pageInput }).strict(),
  output: envelope(summary.extend({ responseCount: z.number().int() })),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const { rows, total } = queryPage<Survey>(ctx, 'surveys', [i.status ? ['status = ?', i.status] : undefined], 'name, id', i)
    return page(rows.map((s) => ({ ...toSummary(s), responseCount: r.surveyResponses.count({ surveyId: s.id }) })), total, i)
  },
})

const addQuestion = defineAction({
  id: 'M19.A04', moduleId: 'M19', name: 'Add survey question',
  description: 'Add a question to a draft survey. Choice questions need options. The key cannot change later.',
  input: z.object({ surveyId: id, key: slug, prompt: z.string().trim().min(1).max(300), type: qType, required: z.boolean().default(false), options: options.optional(), position: z.number().int().min(1).optional() }).strict(),
  output: questionOut.extend({ questionCount: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const s = must(r.surveys, i.surveyId, 'survey')
        draftSurvey(s, 'add a question')
        if (CHOICE.includes(i.type) && !i.options) fail('validation_failed', 'A choice question needs options.', optionError('Options are required for choice questions.'))
        if (!CHOICE.includes(i.type) && i.options) fail('validation_failed', 'Only choice questions take options.', optionError('Options apply to choice questions only.'))
        if (r.surveyQuestions.count({ surveyId: s.id }) >= LIMITS.fieldsPerParent) fail('limit_exceeded', 'The survey has too many questions.', { limit: LIMITS.fieldsPerParent })
        if (r.surveyQuestions.find({ surveyId: s.id, key: i.key })) fail('conflict', 'A question with this key already exists.', { field: 'key' })
        const position = openSlot(ctx, 'survey_questions', 'survey_id', s.id, i.position)
        const row = r.surveyQuestions.insert({ surveyId: s.id, position, key: i.key, prompt: i.prompt, type: i.type, required: i.required, options: i.options ? writeJson(i.options) : null, branching: null })
        return { ...toQuestion(row), questionCount: r.surveyQuestions.count({ surveyId: s.id }) }
      }),
    ),
})

const updateQuestion = defineAction({
  id: 'M19.A05', moduleId: 'M19', name: 'Update survey question',
  description: 'Change the prompt, required flag or options of a question in a draft survey. Needs the question version.',
  input: z.object({ surveyId: id, questionId: id, expectedVersion, prompt: z.string().trim().min(1).max(300).optional(), required: z.boolean().optional(), options: options.optional() }).strict()
    .refine((v) => v.prompt !== undefined || v.required !== undefined || v.options !== undefined, { message: 'Give at least one change.', path: ['prompt'] }),
  output: questionOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const { survey, question } = questionOf(ctx, i.surveyId, i.questionId)
        draftSurvey(survey, 'edit a question')
        checkVersion(question, i.expectedVersion, 'survey question')
        if (i.options && !CHOICE.includes(question.type)) fail('validation_failed', 'Only choice questions take options.', optionError('Options apply to choice questions only.'))
        const patch: Partial<Pick<SurveyQuestion, 'prompt' | 'required' | 'options'>> = {}
        if (i.prompt !== undefined) patch.prompt = i.prompt
        if (i.required !== undefined) patch.required = i.required
        if (i.options) patch.options = writeJson(i.options)
        return toQuestion(repos(ctx).surveyQuestions.update(question.id, i.expectedVersion, patch))
      }),
    ),
})

const setBranching = defineAction({
  id: 'M19.A06', moduleId: 'M19', name: 'Set question branching rules',
  description: 'Replace the branching rules of a question in a draft survey. Jumps go to a later question or the end.',
  input: z.object({ surveyId: id, questionId: id, rules: branchRules, expectedVersion }).strict(),
  output: questionOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const { survey, question } = questionOf(ctx, i.surveyId, i.questionId)
        draftSurvey(survey, 'set branching')
        checkVersion(question, i.expectedVersion, 'survey question')
        const all = r.surveyQuestions.list({ where: { surveyId: survey.id }, orderBy: 'position' })
        const errors: Array<{ key: string; code: string; message: string }> = []
        i.rules.forEach((rule, n) => {
          const at = `rules.${n}`
          if (rule.goTo !== 'end') {
            const target = all.find((q) => q.id === rule.goTo)
            if (!target) errors.push({ key: `${at}.goTo`, code: 'not_found', message: 'The target question is not in this survey.' })
            else if (target.position <= question.position) errors.push({ key: `${at}.goTo`, code: 'backward', message: 'The target must come after this question.' })
          }
          const v = rule.when.value
          const ok =
            question.type === 'rating' ? typeof v === 'number'
            : question.type === 'yes_no' ? typeof v === 'boolean' && ['eq', 'neq'].includes(rule.when.op)
            : question.type === 'single_choice' ? typeof v === 'string' && ['eq', 'neq'].includes(rule.when.op) && (JSON.parse(question.options ?? '[]') as string[]).includes(v)
            : false
          if (!ok) errors.push({ key: `${at}.when`, code: 'type', message: `The condition does not fit a ${question.type} question.` })
        })
        if (errors.length) fail('validation_failed', 'The branching rules are not valid.', { fieldErrors: errors })
        const rules: BranchRules = i.rules
        return toQuestion(r.surveyQuestions.update(question.id, i.expectedVersion, { branching: rules.length ? writeJson(rules) : null }))
      }),
    ),
})

const publish = defineAction({
  id: 'M19.A07', moduleId: 'M19', name: 'Publish survey',
  description: 'Publish a draft survey that has questions so it accepts responses. Locks its structure. Needs confirmation.',
  input: z.object({ surveyId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const s = must(r.surveys, i.surveyId, 'survey')
        draftSurvey(s, 'publish')
        checkVersion(s, i.expectedVersion, 'survey')
        if (r.surveyQuestions.count({ surveyId: s.id }) === 0) fail('precondition_failed', 'The survey has no questions.', { missing: ['questions'] })
        return toSummary(r.surveys.update(s.id, s.version, { status: 'published', publishedAt: nowIso(ctx) }))
      }),
    ),
})

const close = defineAction({
  id: 'M19.A08', moduleId: 'M19', name: 'Close survey',
  description: 'Close a published survey so it stops accepting responses.',
  input: z.object({ surveyId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const s = must(r.surveys, i.surveyId, 'survey')
        assertTransition('survey', s.status, ['published'], 'close')
        checkVersion(s, i.expectedVersion, 'survey')
        return toSummary(r.surveys.update(s.id, s.version, { status: 'closed', closedAt: nowIso(ctx) }))
      }),
    ),
})

const submit = defineAction({
  id: 'M19.A09', moduleId: 'M19', name: 'Submit simulated survey response',
  description: 'Record a simulated response to a published survey after checking answers and branching.',
  input: z.object({ surveyId: id, answers: z.record(z.string().max(40), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(60)).max(25)])), contactId: id.optional() }).strict(),
  output: z.object({ responseId: z.string(), completed: z.boolean(), pathQuestionIds: z.array(z.string()) }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const s = must(r.surveys, i.surveyId, 'survey')
        assertTransition('survey', s.status, ['published'], 'accept responses')
        if (i.contactId) must(r.contacts, i.contactId, 'contact')
        const result = validateSurveyAnswers(r.surveyQuestions.list({ where: { surveyId: s.id }, orderBy: 'position' }), i.answers)
        if (result.errors.length) fail('validation_failed', 'The answers do not match the survey.', { fieldErrors: result.errors })
        const row = r.surveyResponses.insert({ surveyId: s.id, contactId: i.contactId ?? null, answers: writeJson(i.answers, LIMITS.answersBytes), completed: result.completed, submittedAt: nowIso(ctx) })
        return { responseId: row.id, completed: row.completed, pathQuestionIds: result.path }
      }),
    ),
})

const results = defineAction({
  id: 'M19.A10', moduleId: 'M19', name: 'Get survey response summary',
  description: 'Summarize responses per question: answer counts, choice counts and rating averages. Empty survey gives zeros.',
  input: z.object({ surveyId: id, ...rangeInput }).strict(),
  output: z.object({
    responseCount: z.number().int(), completedCount: z.number().int(),
    questions: z.array(z.object({ id: z.string(), key: z.string(), answered: z.number().int(), counts: z.record(z.string(), z.number().int()).optional(), average: z.number().optional() })),
  }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const s = must(r.surveys, i.surveyId, 'survey')
    const { rows } = queryPage<SurveyResponse>(
      ctx, 'survey_responses',
      [['survey_id = ?', s.id], i.from ? ['submitted_at >= ?', i.from] : undefined, i.to ? ['submitted_at < ?', i.to] : undefined],
      'submitted_at, id', { limit: 10_000, offset: 0 }, ['completed'],
    )
    const qs = r.surveyQuestions.list({ where: { surveyId: s.id }, orderBy: 'position' })
    return {
      responseCount: rows.length,
      completedCount: rows.filter((x) => x.completed).length,
      questions: summarizeSurvey(qs, rows.map((x) => JSON.parse(x.answers) as Record<string, unknown>)),
    }
  },
})

export default defineModule({
  id: 'M19',
  name: 'Surveys',
  description: 'Collect feedback with branching questionnaires.',
  actions: [createSurvey, getSurvey, listSurveys, addQuestion, updateQuestion, setBranching, publish, close, submit, results],
})

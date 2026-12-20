import { z } from 'zod'
import { FIELD_TYPES, FORM_STATUSES } from '../domain/types.js'
import type { Form, FormField, FormSubmission } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import {
  LIMITS, assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, openSlot, page, pageInput,
  queryPage, rangeInput, repos, writeJson,
} from './_shared/core.js'
import { type FormRules, formRules, safePattern, validateFormAnswers } from './_shared/rules.js'

const fieldType = z.enum(FIELD_TYPES)
const summary = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), status: z.enum(FORM_STATUSES), version: z.number().int(), publishedAt: z.string().nullable() })
const toSummary = (f: Form) => ({ id: f.id, name: f.name, description: f.description, status: f.status, version: f.version, publishedAt: f.publishedAt })

const fieldOut = z.object({
  id: z.string(), position: z.number().int(), key: z.string(), label: z.string(), type: fieldType, required: z.boolean(),
  options: z.array(z.string()).nullable(), rules: z.record(z.string(), z.unknown()).nullable(), version: z.number().int(),
})
const toField = (f: FormField) => ({
  id: f.id, position: f.position, key: f.key, label: f.label, type: f.type, required: f.required,
  options: f.options ? (JSON.parse(f.options) as string[]) : null, rules: f.rules ? (JSON.parse(f.rules) as Record<string, unknown>) : null, version: f.version,
})

const options = z.array(z.string().min(1).max(60)).min(1).max(LIMITS.optionsPerField)
const slug = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores, starting with a letter.')

const draftForm = (f: Form, attempted: string): void => assertTransition('form', f.status, ['draft'], attempted)
function fieldOf(ctx: Parameters<typeof repos>[0], formId: string, fieldId: string): { form: Form; field: FormField } {
  const r = repos(ctx)
  const form = must(r.forms, formId, 'form')
  const field = must(r.formFields, fieldId, 'form field')
  if (field.formId !== form.id) fail('not_found', 'form field not found.', { entity: 'form field', id: fieldId })
  return { form, field }
}

const createForm = defineAction({
  id: 'M18.A01', moduleId: 'M18', name: 'Create form',
  description: 'Create an empty draft form with a unique name.',
  input: z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(500).optional() }).strict(),
  output: summary,
  effects: ['write'],
  execute: async (i, ctx) => mapStorageErrors(() => toSummary(repos(ctx).forms.insert({ name: i.name, description: i.description ?? null, status: 'draft', publishedAt: null }))),
})

const getForm = defineAction({
  id: 'M18.A02', moduleId: 'M18', name: 'Get form definition',
  description: 'Get a form with its ordered fields.',
  input: z.object({ formId: id }).strict(),
  output: summary.extend({ fields: z.array(fieldOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const f = must(r.forms, i.formId, 'form')
    return { ...toSummary(f), fields: r.formFields.list({ where: { formId: f.id }, orderBy: 'position' }).map(toField) }
  },
})

const listForms = defineAction({
  id: 'M18.A03', moduleId: 'M18', name: 'List forms',
  description: 'List forms with their submission counts, optionally by status.',
  input: z.object({ status: z.enum(FORM_STATUSES).optional(), ...pageInput }).strict(),
  output: envelope(summary.extend({ submissionCount: z.number().int() })),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const { rows, total } = queryPage<Form>(ctx, 'forms', [i.status ? ['status = ?', i.status] : undefined], 'name, id', i)
    return page(rows.map((f) => ({ ...toSummary(f), submissionCount: r.formSubmissions.count({ formId: f.id }) })), total, i)
  },
})

const addField = defineAction({
  id: 'M18.A04', moduleId: 'M18', name: 'Add form field',
  description: 'Add a field to a draft form. Select fields need options. The key cannot change later.',
  input: z.object({ formId: id, key: slug, label: z.string().trim().min(1).max(120), type: fieldType, required: z.boolean().default(false), options: options.optional(), position: z.number().int().min(1).optional() }).strict(),
  output: fieldOut.extend({ fieldCount: z.number().int() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const form = must(r.forms, i.formId, 'form')
        draftForm(form, 'add a field')
        if (i.type === 'select' && !i.options) fail('validation_failed', 'A select field needs options.', { fieldErrors: [{ key: 'options', code: 'required', message: 'Options are required for select fields.' }] })
        if (i.type !== 'select' && i.options) fail('validation_failed', 'Only select fields take options.', { fieldErrors: [{ key: 'options', code: 'not_allowed', message: 'Options apply to select fields only.' }] })
        if (r.formFields.count({ formId: form.id }) >= LIMITS.fieldsPerParent) fail('limit_exceeded', 'The form has too many fields.', { limit: LIMITS.fieldsPerParent })
        if (r.formFields.find({ formId: form.id, key: i.key })) fail('conflict', 'A field with this key already exists.', { field: 'key' })
        const position = openSlot(ctx, 'form_fields', 'form_id', form.id, i.position)
        const row = r.formFields.insert({ formId: form.id, position, key: i.key, label: i.label, type: i.type, required: i.required, options: i.options ? writeJson(i.options) : null, rules: null })
        return { ...toField(row), fieldCount: r.formFields.count({ formId: form.id }) }
      }),
    ),
})

const updateField = defineAction({
  id: 'M18.A05', moduleId: 'M18', name: 'Update form field',
  description: 'Change the label, required flag or options of a field in a draft form. Needs the field version.',
  input: z.object({ formId: id, fieldId: id, expectedVersion, label: z.string().trim().min(1).max(120).optional(), required: z.boolean().optional(), options: options.optional() }).strict()
    .refine((v) => v.label !== undefined || v.required !== undefined || v.options !== undefined, { message: 'Give at least one change.', path: ['label'] }),
  output: fieldOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const { form, field } = fieldOf(ctx, i.formId, i.fieldId)
        draftForm(form, 'edit a field')
        checkVersion(field, i.expectedVersion, 'form field')
        if (i.options && field.type !== 'select') fail('validation_failed', 'Only select fields take options.', { fieldErrors: [{ key: 'options', code: 'not_allowed', message: 'Options apply to select fields only.' }] })
        const patch: Partial<Pick<FormField, 'label' | 'required' | 'options'>> = {}
        if (i.label !== undefined) patch.label = i.label
        if (i.required !== undefined) patch.required = i.required
        if (i.options) patch.options = writeJson(i.options)
        return toField(repos(ctx).formFields.update(field.id, i.expectedVersion, patch))
      }),
    ),
})

const reorder = defineAction({
  id: 'M18.A06', moduleId: 'M18', name: 'Reorder form fields',
  description: 'Set the order of all fields of a draft form. Give every field id exactly once.',
  input: z.object({ formId: id, fieldIds: z.array(id).min(1).max(LIMITS.fieldsPerParent), expectedVersion }).strict(),
  output: z.object({ version: z.number().int(), fields: z.array(fieldOut) }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const form = must(r.forms, i.formId, 'form')
        draftForm(form, 'reorder fields')
        checkVersion(form, i.expectedVersion, 'form')
        const existing = r.formFields.list({ where: { formId: form.id }, orderBy: 'position' })
        const have = new Set(existing.map((f) => f.id))
        const given = new Set(i.fieldIds)
        const missing = [...have].filter((x) => !given.has(x))
        const unexpected = [...given].filter((x) => !have.has(x))
        if (missing.length || unexpected.length || given.size !== i.fieldIds.length) {
          fail('validation_failed', 'fieldIds must list every field of the form exactly once.', { missing, unexpected, duplicates: given.size !== i.fieldIds.length })
        }
        ctx.storage.run('UPDATE form_fields SET position = position + 1000 WHERE form_id = ?', form.id)
        i.fieldIds.forEach((fid, idx) => ctx.storage.run('UPDATE form_fields SET position = ? WHERE id = ?', idx + 1, fid))
        const updated = r.forms.update(form.id, i.expectedVersion, {})
        return { version: updated.version, fields: r.formFields.list({ where: { formId: form.id }, orderBy: 'position' }).map(toField) }
      }),
    ),
})

const RULES_BY_TYPE: Record<string, Array<keyof FormRules>> = {
  text: ['minLength', 'maxLength', 'pattern'], email: ['minLength', 'maxLength'], phone: ['minLength', 'maxLength'], number: ['min', 'max'], select: [], checkbox: [], date: [],
}

const setRules = defineAction({
  id: 'M18.A07', moduleId: 'M18', name: 'Set form validation rules',
  description: 'Replace the validation rules of a field in a draft form. Rule types must fit the field type.',
  input: z.object({ formId: id, fieldId: id, expectedVersion, rules: formRules }).strict(),
  output: fieldOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const { form, field } = fieldOf(ctx, i.formId, i.fieldId)
        draftForm(form, 'set rules')
        checkVersion(field, i.expectedVersion, 'form field')
        const allowed = RULES_BY_TYPE[field.type] ?? []
        const errors: Array<{ key: string; code: string; message: string }> = []
        for (const k of Object.keys(i.rules) as Array<keyof FormRules>) {
          if (!allowed.includes(k)) errors.push({ key: `rules.${k}`, code: 'not_allowed', message: `${k} does not apply to ${field.type} fields.` })
        }
        const { minLength, maxLength, min, max, pattern } = i.rules
        if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) errors.push({ key: 'rules.minLength', code: 'range', message: 'minLength is above maxLength.' })
        if (min !== undefined && max !== undefined && min > max) errors.push({ key: 'rules.min', code: 'range', message: 'min is above max.' })
        if (pattern !== undefined && !safePattern(pattern)) errors.push({ key: 'rules.pattern', code: 'pattern', message: 'The pattern is not valid or not allowed.' })
        if (errors.length) fail('validation_failed', 'The rules are not valid for this field.', { fieldErrors: errors })
        const empty = Object.keys(i.rules).length === 0
        return toField(repos(ctx).formFields.update(field.id, i.expectedVersion, { rules: empty ? null : writeJson(i.rules) }))
      }),
    ),
})

const publish = defineAction({
  id: 'M18.A08', moduleId: 'M18', name: 'Publish form',
  description: 'Publish a draft form that has fields so it accepts submissions. Locks its structure. Needs confirmation.',
  input: z.object({ formId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: summary,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const f = must(r.forms, i.formId, 'form')
        draftForm(f, 'publish')
        checkVersion(f, i.expectedVersion, 'form')
        if (r.formFields.count({ formId: f.id }) === 0) fail('precondition_failed', 'The form has no fields.', { missing: ['fields'] })
        return toSummary(r.forms.update(f.id, f.version, { status: 'published', publishedAt: nowIso(ctx) }))
      }),
    ),
})

const submit = defineAction({
  id: 'M18.A09', moduleId: 'M18', name: 'Submit simulated form response',
  description: 'Record a simulated submission on a published form after checking answers against its fields.',
  input: z.object({ formId: id, answers: z.record(z.string().max(40), z.union([z.string().max(1000), z.number(), z.boolean()])), contactId: id.optional() }).strict(),
  output: z.object({ submissionId: z.string(), contactLinked: z.boolean() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const form = must(r.forms, i.formId, 'form')
        assertTransition('form', form.status, ['published'], 'accept submissions')
        if (i.contactId) must(r.contacts, i.contactId, 'contact')
        const errors = validateFormAnswers(r.formFields.list({ where: { formId: form.id }, orderBy: 'position' }), i.answers)
        if (errors.length) fail('validation_failed', 'The answers do not match the form.', { fieldErrors: errors })
        const row = r.formSubmissions.insert({ formId: form.id, contactId: i.contactId ?? null, answers: writeJson(i.answers, LIMITS.answersBytes), submittedAt: nowIso(ctx), simulated: true })
        return { submissionId: row.id, contactLinked: i.contactId !== undefined }
      }),
    ),
})

const redact = (answers: Record<string, unknown>): Record<string, string | number | boolean> =>
  Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : (v as string | number | boolean)]))

const listSubmissions = defineAction({
  id: 'M18.A10', moduleId: 'M18', name: 'List form submissions',
  description: 'List submissions of a form, newest first, by contact or time window. Long answers are shortened.',
  input: z.object({ formId: id, contactId: id.optional(), ...rangeInput, ...pageInput }).strict(),
  output: envelope(z.object({ id: z.string(), contactId: z.string().nullable(), submittedAt: z.string(), answers: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) })),
  effects: ['read'],
  execute: async (i, ctx) => {
    must(repos(ctx).forms, i.formId, 'form')
    const { rows, total } = queryPage<FormSubmission>(
      ctx, 'form_submissions',
      [['form_id = ?', i.formId], i.contactId ? ['contact_id = ?', i.contactId] : undefined, i.from ? ['submitted_at >= ?', i.from] : undefined, i.to ? ['submitted_at < ?', i.to] : undefined],
      'submitted_at DESC, id', i,
    )
    return page(rows.map((s) => ({ id: s.id, contactId: s.contactId, submittedAt: s.submittedAt, answers: redact(JSON.parse(s.answers) as Record<string, unknown>) })), total, i)
  },
})

export default defineModule({
  id: 'M18',
  name: 'Forms',
  description: 'Capture structured input through reusable forms.',
  actions: [createForm, getForm, listForms, addField, updateField, reorder, setRules, publish, submit, listSubmissions],
})

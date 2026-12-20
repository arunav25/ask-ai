import { z } from 'zod'
import { CUSTOM_FIELD_TYPES, type CustomFieldDef, type EntityType, SMART_LIST_MODULES, type SmartListModule } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import type { SqlValue } from '../storage/db.js'
import { mustExist } from './_shared/entities.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { type FieldOption, RULE_KEYS, readOptions, readRules, typedValue, validateFieldValue } from './_shared/fieldValue.js'
import { writeJson } from './_shared/json.js'
import { paginate } from './_shared/page.js'
import type { Scope } from './_shared/scope.js'
import { expectedVersion, idSchema, isoDate, pageInput, pageOutput, shortText } from './_shared/schemas.js'

const moduleEnum = z.enum(SMART_LIST_MODULES)
const typeEnum = z.enum(CUSTOM_FIELD_TYPES)
const keySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'must be lower case letters, digits and underscores, starting with a letter')
const helpText = z.string().trim().min(1).max(500)
const optionIn = z.object({ value: shortText.max(100), label: shortText }).strict()
const rulesIn = z.object({
  minLength: z.number().int().min(0).max(2000).optional(),
  maxLength: z.number().int().min(1).max(2000).optional(),
  pattern: z.string().min(1).max(200).optional(),
  min: z.union([z.number(), isoDate]).optional(),
  max: z.union([z.number(), isoDate]).optional(),
  integer: z.boolean().optional(),
}).strict()

const optionOut = z.object({ value: z.string(), label: z.string(), retired: z.boolean() }).strict()
const defOut = z.object({
  id: z.string(), module: moduleEnum, key: z.string(), label: z.string(), type: typeEnum, help: z.string().nullable(),
  validation: z.record(z.string(), z.unknown()), options: z.array(optionOut), archived: z.boolean(),
  valueCount: z.number().int(), version: z.number().int(),
}).strict()
const slim = z.object({ id: z.string(), key: z.string(), label: z.string(), type: typeEnum, archived: z.boolean(), version: z.number().int() }).strict()
const scalar = z.union([z.string(), z.number(), z.boolean()])

const ENTITY_OF: Record<SmartListModule, EntityType> = { contacts: 'contact', companies: 'company', leads: 'lead', opportunities: 'opportunity', tasks: 'task' }

const valueCount = (s: Scope, fieldId: string): number =>
  s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM custom_field_values WHERE field_id = ? AND workspace_id = ?', fieldId, s.ws)?.n ?? 0

const toOut = (s: Scope, d: CustomFieldDef): z.input<typeof defOut> => ({
  id: d.id, module: d.module, key: d.key, label: d.label, type: d.type, help: d.help, validation: readRules(d) as Record<string, unknown>,
  options: readOptions(d), archived: d.archived, valueCount: valueCount(s, d.id), version: d.version,
})
const find = (s: Scope, id: string): CustomFieldDef => mustFind(s.repos.customFieldDefs, id, 'Custom field')

/** Counts stored values that break `candidate` rules. */
function violations(s: Scope, d: CustomFieldDef, candidate: CustomFieldDef): number {
  let n = 0
  for (const v of s.repos.customFieldValues.list({ where: { fieldId: d.id } })) {
    try {
      validateFieldValue(candidate, typedValue(d.type, v.valueText))
    } catch {
      n++
    }
  }
  return n
}

const M = 'M10'
export default defineModule({
  id: M,
  name: 'Custom Fields',
  description: 'Workspace-defined extra fields on contacts, companies, leads, opportunities and tasks.',
  actions: [
    defineAction({
      id: 'M10.A01', moduleId: M, name: 'Create custom field', effects: ['write'],
      description: 'Defines a custom field for a module. Dropdown fields need options. Use when: tracking a new attribute. Returns: the field definition.',
      input: z.object({ module: moduleEnum, key: keySchema, label: shortText, type: typeEnum, help: helpText.optional(), options: z.array(optionIn).max(50).optional() }).strict(),
      output: defOut,
      execute: (i, ctx) => write(ctx, (s) => {
        let options: FieldOption[] = []
        if (i.type === 'dropdown') {
          if (!i.options?.length) fail('invalid_input', 'A dropdown field needs at least one option')
          if (new Set(i.options.map((o) => o.value)).size !== i.options.length) fail('invalid_input', 'Option values must be unique')
          options = i.options.map((o) => ({ ...o, retired: false }))
        } else if (i.options?.length) fail('invalid_input', 'Only dropdown fields take options')
        const dup = s.repos.customFieldDefs.find({ module: i.module, key: i.key })
        if (dup) fail('duplicate', `A field with this key already exists (id: ${dup.id})`)
        return toOut(s, s.repos.customFieldDefs.insert({
          id: s.newId('cf'), module: i.module, key: i.key, label: i.label, type: i.type, help: i.help ?? null,
          validationJson: '{}', optionsJson: writeJson(options),
        }))
      }),
    }),
    defineAction({
      id: 'M10.A02', moduleId: M, name: 'Get field definition', effects: ['read'],
      description: 'Reads one custom field with rules, options and value count. Use when: inspecting a field. Returns: the definition.',
      input: z.object({ id: idSchema }).strict(), output: defOut,
      execute: (i, ctx) => read(ctx, (s) => toOut(s, find(s, i.id))),
    }),
    defineAction({
      id: 'M10.A03', moduleId: M, name: 'List fields for module', effects: ['read'],
      description: 'Lists custom fields of one module. Archived are hidden by default. Use when: seeing which extra fields exist. Returns: a page of id, key, label, type.',
      input: z.object({ module: moduleEnum, includeArchived: z.boolean().default(false), ...pageInput }).strict(), output: pageOutput(slim),
      execute: (i, ctx) => read(ctx, (s) => {
        const params: SqlValue[] = [s.ws, i.module]
        return paginate(s, {
          select: 'id, key, label, type, archived, version', from: 'custom_field_defs',
          where: `workspace_id = ? AND module = ?${i.includeArchived ? '' : ' AND archived = 0'}`, params, order: 'key, id',
          map: (r) => ({ id: String(r.id), key: String(r.key), label: String(r.label), type: r.type as CustomFieldDef['type'], archived: r.archived === 1, version: Number(r.version) }),
        }, i)
      }),
    }),
    defineAction({
      id: 'M10.A04', moduleId: M, name: 'Rename field label', effects: ['write'],
      description: 'Changes the display label of a custom field. The key stays. Use when: fixing a field name. Returns: the definition.',
      input: z.object({ id: idSchema, label: shortText, expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => toOut(s, updateRow(s.repos.customFieldDefs, find(s, i.id), i.expectedVersion, { label: i.label }))),
    }),
    defineAction({
      id: 'M10.A05', moduleId: M, name: 'Update field help text', effects: ['write'],
      description: 'Sets or clears the help text of a custom field. Use when: explaining a field to users. Returns: the definition.',
      input: z.object({ id: idSchema, help: helpText.nullable(), expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => toOut(s, updateRow(s.repos.customFieldDefs, find(s, i.id), i.expectedVersion, { help: i.help }))),
    }),
    defineAction({
      id: 'M10.A06', moduleId: M, name: 'Set field validation rules', effects: ['write'],
      description: 'Replaces the validation rules of a field (text length and pattern, number range, date range). Refused if stored values break them. Use when: tightening a field. Returns: the definition.',
      input: z.object({ id: idSchema, rules: rulesIn, expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const d = find(s, i.id)
        const allowed = RULE_KEYS[d.type]
        const given = Object.entries(i.rules).filter(([, v]) => v !== undefined)
        for (const [k] of given) if (!allowed.includes(k)) fail('invalid_input', `Rule ${k} does not apply to ${d.type} fields`)
        const r = i.rules
        if (d.type === 'number' && [r.min, r.max].some((v) => typeof v === 'string')) fail('invalid_input', 'Number rules need numeric min and max')
        if (d.type === 'date' && [r.min, r.max].some((v) => typeof v === 'number')) fail('invalid_input', 'Date rules need YYYY-MM-DD min and max')
        if (r.min !== undefined && r.max !== undefined && r.min > r.max) fail('invalid_input', 'min must not exceed max')
        if (r.minLength !== undefined && r.maxLength !== undefined && r.minLength > r.maxLength) fail('invalid_input', 'minLength must not exceed maxLength')
        if (r.pattern !== undefined) {
          try { new RegExp(r.pattern) } catch { fail('invalid_input', 'pattern is not a valid regular expression') }
        }
        const validationJson = writeJson(Object.fromEntries(given))
        const bad = violations(s, d, { ...d, validationJson })
        if (bad > 0) fail('invalid_state', `${bad} stored value(s) would break these rules (id: ${d.id})`)
        return toOut(s, updateRow(s.repos.customFieldDefs, d, i.expectedVersion, { validationJson }))
      }),
    }),
    defineAction({
      id: 'M10.A07', moduleId: M, name: 'Add dropdown option', effects: ['write'],
      description: 'Adds an option to a dropdown field. Use when: allowing a new choice. Returns: the definition.',
      input: z.object({ id: idSchema, option: optionIn, expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const d = find(s, i.id)
        if (d.type !== 'dropdown') fail('invalid_state', `Field is not a dropdown (id: ${d.id})`)
        const opts = readOptions(d)
        if (opts.some((o) => o.value === i.option.value)) fail('duplicate', `Option already exists (id: ${d.id})`)
        opts.push({ ...i.option, retired: false })
        return toOut(s, updateRow(s.repos.customFieldDefs, d, i.expectedVersion, { optionsJson: writeJson(opts) }))
      }),
    }),
    defineAction({
      id: 'M10.A08', moduleId: M, name: 'Retire dropdown option', effects: ['write'],
      description: 'Retires a dropdown option: stored values stay readable, new values are refused. Use when: dropping a choice. Returns: the definition.',
      input: z.object({ id: idSchema, value: shortText.max(100), expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => {
        const d = find(s, i.id)
        if (d.type !== 'dropdown') fail('invalid_state', `Field is not a dropdown (id: ${d.id})`)
        const opts = readOptions(d)
        const opt = opts.find((o) => o.value === i.value)
        if (!opt) fail('not_found', `Option not found (id: ${d.id})`)
        opt.retired = true
        return toOut(s, updateRow(s.repos.customFieldDefs, d, i.expectedVersion, { optionsJson: writeJson(opts) }))
      }),
    }),
    defineAction({
      id: 'M10.A09', moduleId: M, name: 'Set record field value', effects: ['write'],
      description: 'Sets or clears (null) a custom field value on a record of the field module. Use when: filling a field, clearing it. Returns: the stored typed value.',
      input: z.object({ fieldId: idSchema, entityId: idSchema, value: scalar.nullable() }).strict(),
      output: z.object({ fieldId: z.string(), entityType: z.string(), entityId: z.string(), value: scalar.nullable() }).strict(),
      execute: (i, ctx) => write(ctx, (s) => {
        const d = find(s, i.fieldId)
        const entityType = ENTITY_OF[d.module]
        mustExist(s, entityType, i.entityId)
        const existing = s.repos.customFieldValues.find({ fieldId: d.id, entityType, entityId: i.entityId })
        if (i.value === null) {
          if (existing) s.db.run('DELETE FROM custom_field_values WHERE id = ? AND workspace_id = ?', existing.id, s.ws)
          return { fieldId: d.id, entityType, entityId: i.entityId, value: null }
        }
        if (d.archived) fail('invalid_state', `Field is archived (id: ${d.id})`)
        const text = validateFieldValue(d, i.value)
        if (existing) s.repos.customFieldValues.update(existing.id, existing.version, { valueText: text })
        else s.repos.customFieldValues.insert({ id: s.newId('cfv'), fieldId: d.id, entityType, entityId: i.entityId, valueText: text })
        return { fieldId: d.id, entityType, entityId: i.entityId, value: typedValue(d.type, text) }
      }),
    }),
    defineAction({
      id: 'M10.A10', moduleId: M, name: 'Archive custom field', effects: ['destructive'],
      description: 'Archives a custom field. Stored values are kept but no new values are accepted. Use when: retiring a field. Returns: the definition.',
      input: z.object({ id: idSchema, expectedVersion }).strict(), output: defOut,
      execute: (i, ctx) => write(ctx, (s) => toOut(s, updateRow(s.repos.customFieldDefs, find(s, i.id), i.expectedVersion, { archived: true }))),
    }),
  ],
})

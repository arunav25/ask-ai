import { z } from 'zod'
import type { VarSpec } from '../domain/comms.js'
import { TEMPLATE_KINDS } from '../domain/types.js'
import type { MessageTemplate } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import { type Scalar, extractVars, optionalNames, render } from './_comms/render.js'
import { buildRenderContext, mergeData } from './_comms/context.js'
import { checkDeclared, parseVars, varSpec, withInferred } from './_comms/templates.js'
import { assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, page, pageInput, queryPage, repos } from './_shared/core.js'
import { likeContains } from './_shared/page.js'
import { variablesInput } from './_comms/messaging.js'

const kind = z.enum(TEMPLATE_KINDS)
const varOut = z.object({ name: z.string(), required: z.boolean(), sample: z.string().nullable() })
const tplOut = z.object({
  id: z.string(), name: z.string(), kind, subject: z.string().nullable(), body: z.string(), variables: z.array(varOut),
  versionNo: z.number().int(), archivedAt: z.string().nullable(), version: z.number().int(),
})
const toTpl = (t: MessageTemplate) => ({
  id: t.id, name: t.name, kind: t.kind, subject: t.subject, body: t.body, variables: parseVars(t.variablesJson), versionNo: t.headVersion, archivedAt: t.archivedAt, version: t.version,
})
const name = z.string().trim().min(1).max(120)
const subject = z.string().trim().max(200)
const body = z.string().min(1).max(5000)
const varList = z.array(varSpec).max(30)

const fieldFail = (key: string, code: string, message: string): never => fail('validation_failed', message, { fieldErrors: [{ key, code, message }] })

/** The subject rule: email templates need one, SMS templates have none. */
function checkSubject(k: 'email' | 'sms', s: string | null | undefined): string | null {
  if (k === 'sms') return s ? fieldFail('subject', 'not_allowed', 'An SMS template has no subject.') : null
  return s?.trim() ? s.trim() : fieldFail('subject', 'required', 'An email template needs a subject.')
}

function undeclared(vars: readonly VarSpec[], ...texts: Array<string | null | undefined>): string[] {
  const names = new Set(vars.map((v) => v.name))
  return extractVars(...texts).filter((n) => !names.has(n))
}
function requireCovered(vars: readonly VarSpec[], ...texts: Array<string | null | undefined>): void {
  const missing = undeclared(vars, ...texts)
  if (missing.length) fail('validation_failed', `Undeclared template variables: ${missing.join(', ')}.`, { missing, fieldErrors: missing.map((key) => ({ key, code: 'undeclared_variable' })) })
}
const live = (t: MessageTemplate): MessageTemplate => (t.archivedAt ? fail('invalid_state', 'The template is archived.', { entity: 'template', id: t.id }) : t)
const writeVars = (v: readonly VarSpec[]): string => JSON.stringify(v)

const create = defineAction({
  id: 'M14.A01', moduleId: 'M14', name: 'Create message template',
  description: 'Create an email or SMS template. Variables in {{path}} form are declared or inferred from the text.',
  input: z.object({ name, kind, subject: subject.optional(), body, variables: varList.optional() }).strict(),
  output: tplOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const subj = checkSubject(i.kind, i.subject)
        let vars: VarSpec[]
        if (i.variables) {
          checkDeclared(i.variables)
          requireCovered(i.variables, subj, i.body)
          vars = i.variables
        } else vars = withInferred([], subj, i.body)
        return toTpl(r.templates.insert({ name: i.name, kind: i.kind, subject: subj, body: i.body, variablesJson: writeVars(vars) }))
      }),
    ),
})

const get = defineAction({
  id: 'M14.A02', moduleId: 'M14', name: 'Get template',
  description: 'Get a message template with its variables and, on request, its earlier versions.',
  input: z.object({ templateId: id, includeVersions: z.boolean().default(false) }).strict(),
  output: tplOut.extend({ versions: z.array(z.object({ versionNo: z.number().int(), subject: z.string().nullable(), body: z.string(), savedAt: z.string() })) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const t = must(r.templates, i.templateId, 'template')
    const versions = i.includeVersions ? r.templateVersions.list({ where: { templateId: t.id }, orderBy: 'versionNo' }).map((v) => ({ versionNo: v.versionNo, subject: v.subject, body: v.body, savedAt: v.createdAt })) : []
    return { ...toTpl(t), versions }
  },
})

const search = defineAction({
  id: 'M14.A03', moduleId: 'M14', name: 'Search templates',
  description: 'Find the email template to draft reminders for overdue invoices, or any template by kind or name. Archived templates are hidden unless asked for.',
  input: z.object({ kind: kind.optional(), text: z.string().trim().min(1).max(100).optional(), includeArchived: z.boolean().default(false), ...pageInput }).strict(),
  output: envelope(tplOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    const { rows, total } = queryPage<Record<string, unknown>>(
      ctx, 'message_templates',
      [i.kind ? ['kind = ?', i.kind] : undefined, i.text ? ["name LIKE ? ESCAPE '\\'", likeContains(i.text)] : undefined, i.includeArchived ? undefined : ['archived_at IS NULL']],
      'name, id', i,
    )
    const ids = rows.map((x) => x.id as string)
    const r = repos(ctx)
    return page(ids.map((x) => toTpl(r.templates.getOrThrow(x))), total, i)
  },
})

const update = defineAction({
  id: 'M14.A04', moduleId: 'M14', name: 'Update template content',
  description: 'Change the subject and body of a template. The previous content is kept as a version.',
  input: z.object({ templateId: id, subject: subject.optional(), body, expectedVersion: expectedVersion.optional() }).strict(),
  output: tplOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = live(must(r.templates, i.templateId, 'template'))
        checkVersion(t, i.expectedVersion, 'template')
        const subj = checkSubject(t.kind, i.subject ?? t.subject)
        r.templateVersions.insert({ templateId: t.id, versionNo: t.headVersion, subject: t.subject, body: t.body })
        const vars = withInferred(parseVars(t.variablesJson), subj, i.body)
        return toTpl(r.templates.update(t.id, t.version, { subject: subj, body: i.body, headVersion: t.headVersion + 1, variablesJson: writeVars(vars) }))
      }),
    ),
})

/** Where a live template is still used. Completed campaigns and unpublished workflows do not count. */
function references(ctx: Parameters<typeof repos>[0], t: MessageTemplate): string[] {
  const r = repos(ctx)
  const out: string[] = []
  for (const s of r.campaignSteps.list({ where: { templateId: t.id } })) {
    const c = r.campaigns.get(s.campaignId)
    if (c && c.status !== 'completed') out.push(`campaign ${c.id}`)
  }
  for (const s of r.workflowSteps.list()) {
    let tid: unknown
    try { tid = (JSON.parse(s.config) as { templateId?: unknown }).templateId } catch { continue }
    const w = tid === t.id ? r.workflows.get(s.workflowId) : undefined
    if (w && w.status === 'published') out.push(`workflow ${w.id}`)
  }
  if (r.workspace.get().reminderTemplateId === t.id) out.push('workspace reminder template')
  return [...new Set(out)]
}

const archive = defineAction({
  id: 'M14.A05', moduleId: 'M14', name: 'Archive template',
  description: 'Archive a template so it cannot be used for new drafts. Blocked while a campaign, workflow or the reminder setting uses it.',
  input: z.object({ templateId: id, expectedVersion: expectedVersion.optional() }).strict(),
  output: z.object({ id: z.string(), name: z.string(), archivedAt: z.string(), version: z.number().int() }),
  effects: ['write', 'destructive'],
  scope: { noun: 'templates', targets: (a: { templateId: string }) => [a.templateId] },
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.templates, i.templateId, 'template')
        assertTransition('template', t.archivedAt ? 'archived' : 'active', ['active'], 'archive it')
        checkVersion(t, i.expectedVersion, 'template')
        const refs = references(ctx, t)
        if (refs.length) fail('precondition_failed', `The template is in use by: ${refs.join(', ')}.`, { missing: ['unreferenced_template'], references: refs })
        const done = r.templates.update(t.id, t.version, { archivedAt: nowIso(ctx) })
        return { id: done.id, name: done.name, archivedAt: done.archivedAt as string, version: done.version }
      }),
    ),
})

const duplicate = defineAction({
  id: 'M14.A06', moduleId: 'M14', name: 'Duplicate template',
  description: 'Copy a template, with its variables, under a new name. The copy starts at version 1.',
  input: z.object({ templateId: id, name }).strict(),
  output: tplOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = must(r.templates, i.templateId, 'template')
        return toTpl(r.templates.insert({ name: i.name, kind: t.kind, subject: t.subject, body: t.body, variablesJson: t.variablesJson }))
      }),
    ),
})

const define = defineAction({
  id: 'M14.A07', moduleId: 'M14', name: 'Define template variables',
  description: 'Replace the declared variables of a template, with required flags and sample values.',
  input: z.object({ templateId: id, variables: varList, expectedVersion: expectedVersion.optional() }).strict(),
  output: tplOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = live(must(r.templates, i.templateId, 'template'))
        checkVersion(t, i.expectedVersion, 'template')
        checkDeclared(i.variables)
        requireCovered(i.variables, t.subject, t.body)
        return toTpl(r.templates.update(t.id, t.version, { variablesJson: writeVars(i.variables) }))
      }),
    ),
})

const validate = defineAction({
  id: 'M14.A08', moduleId: 'M14', name: 'Validate template variables',
  description: 'Check the variables a caller can supply against the ones a template uses. Reports missing, unused and undeclared names.',
  input: z.object({ templateId: id, variables: z.array(z.string().min(1).max(80)).max(60).optional() }).strict(),
  output: z.object({ ok: z.boolean(), missing: z.array(z.string()), unused: z.array(z.string()), unknown: z.array(z.string()) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const t = must(repos(ctx).templates, i.templateId, 'template')
    const declared = parseVars(t.variablesJson)
    const used = extractVars(t.subject, t.body)
    const supplied = new Set(i.variables ?? declared.map((v) => v.name))
    const optional = optionalNames(declared)
    const missing = used.filter((n) => !supplied.has(n) && !optional.has(n))
    const unknown = undeclared(declared, t.subject, t.body)
    return { ok: missing.length === 0 && unknown.length === 0, missing, unused: [...supplied].filter((n) => !used.includes(n)), unknown }
  },
})

const renderSample = defineAction({
  id: 'M14.A09', moduleId: 'M14', name: 'Render template with sample data',
  description: 'Render a template to text without storing anything. Uses sample, contact and invoice data, then given values. Use it to preview an invoice reminder.',
  input: z.object({ templateId: id, data: variablesInput.optional(), contactId: id.optional(), invoiceId: id.optional() }).strict(),
  output: z.object({ subject: z.string().nullable(), body: z.string(), missing: z.array(z.string()) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const t = must(r.templates, i.templateId, 'template')
    const vars = parseVars(t.variablesJson)
    const samples: Record<string, Scalar> = {}
    for (const v of vars) if (v.sample !== null) samples[v.name] = v.sample
    const { data: fromRecords } = buildRenderContext(r, { contactId: i.contactId, invoiceId: i.invoiceId })
    const data = mergeData({ ...samples, ...fromRecords }, i.data)
    const optional = optionalNames(vars)
    const b = render(t.body, data, optional)
    const s = t.subject === null ? null : render(t.subject, data, optional)
    return { subject: s?.text ?? null, body: b.text, missing: [...new Set([...(s?.missing ?? []), ...b.missing])] }
  },
})

const restore = defineAction({
  id: 'M14.A10', moduleId: 'M14', name: 'Restore template version',
  description: 'Restore the content of an earlier version. It becomes a new current version, so history is kept.',
  input: z.object({ templateId: id, versionNo: z.number().int().min(1), expectedVersion: expectedVersion.optional() }).strict(),
  output: tplOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const t = live(must(r.templates, i.templateId, 'template'))
        checkVersion(t, i.expectedVersion, 'template')
        const old = r.templateVersions.find({ templateId: t.id, versionNo: i.versionNo }) ?? fail('not_found', `Version ${i.versionNo} of the template was not found.`, { entity: 'template_version', id: `${t.id}#${i.versionNo}` })
        r.templateVersions.insert({ templateId: t.id, versionNo: t.headVersion, subject: t.subject, body: t.body })
        const vars = withInferred(parseVars(t.variablesJson), old.subject, old.body)
        return toTpl(r.templates.update(t.id, t.version, { subject: old.subject, body: old.body, headVersion: t.headVersion + 1, variablesJson: writeVars(vars) }))
      }),
    ),
})

export default defineModule({
  id: 'M14', name: 'Message Templates', description: 'Reusable email and SMS templates with variables, versions and archive.',
  actions: [create, get, search, update, archive, duplicate, define, validate, renderSample, restore],
})

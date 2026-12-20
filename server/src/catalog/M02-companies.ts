import { z } from 'zod'
import type { Company } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { repointColumn, repointPolymorphic } from './_shared/contactMerge.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { expectedVersion, idSchema, pageInput, pageOutput, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'

const M = 'M02'
const domainSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/, 'must be a domain name').max(200)

const companyOut = z
  .object({
    id: z.string(),
    name: z.string(),
    domain: z.string().nullable(),
    ownerId: z.string().nullable(),
    accountManagerId: z.string().nullable(),
    archived: z.boolean(),
    mergedIntoId: z.string().nullable(),
    version: z.number().int(),
  })
  .strict()

const toCompany = (c: Company): z.infer<typeof companyOut> => ({
  id: c.id,
  name: c.name,
  domain: c.domain,
  ownerId: c.ownerId,
  accountManagerId: c.accountManagerId,
  archived: c.archived,
  mergedIntoId: c.mergedIntoId,
  version: c.version,
})

/** A merged-away company behaves as if it does not exist. */
function getCompany(s: Scope, id: string): Company {
  const c = mustFind(s.repos.companies, id, 'Company')
  if (c.mergedIntoId) fail('not_found', `Company not found (id: ${id})`)
  return c
}

function assertActiveUser(s: Scope, id: string, what: string): void {
  const u = s.repos.users.get(id)
  if (!u || !u.active) fail('invalid_reference', `${what} must be an active user (id: ${id})`)
}

function assertDomainFree(s: Scope, domain: string, exceptId: string): void {
  const hit = s.db.get<{ id: string }>(
    'SELECT id FROM companies WHERE workspace_id = ? AND lower(domain) = ? AND merged_into_id IS NULL AND id <> ? ORDER BY id LIMIT 1',
    s.ws,
    domain,
    exceptId,
  )
  if (hit) fail('duplicate', `Company already exists (id: ${hit.id})`)
}

function getContactOf(s: Scope, id: string) {
  const c = mustFind(s.repos.contacts, id, 'Contact')
  if (c.mergedIntoId) fail('not_found', `Contact not found (id: ${id})`)
  return c
}

const summary = z.object({ id: z.string(), name: z.string(), domain: z.string().nullable(), ownerId: z.string().nullable(), version: z.number().int() }).strict()

const A01 = defineAction({
  id: 'M02.A01',
  moduleId: M,
  name: 'Create company',
  description: 'Creates a company with a name and optional domain and owner. Use when: adding a new account, saving a customer organisation. Returns: the new company; a duplicate domain returns the existing id.',
  input: z.object({ name: shortText, domain: domainSchema.optional(), ownerId: idSchema.optional() }).strict(),
  output: companyOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      if (i.domain) assertDomainFree(s, i.domain, '')
      if (i.ownerId) assertActiveUser(s, i.ownerId, 'Owner')
      const c = s.repos.companies.insert({ id: s.newId('co'), name: i.name, domain: i.domain ?? null, ownerId: i.ownerId ?? null })
      logActivity(s, { kind: 'company.created', entityType: 'company', entityId: c.id, summary: 'Company created' })
      return toCompany(c)
    }),
})

const A02 = defineAction({
  id: 'M02.A02',
  moduleId: M,
  name: 'Get company details',
  description: 'Returns one company with its owner and account manager. Use when: opening an account, checking who manages it. Returns: the full company.',
  input: z.object({ id: idSchema }).strict(),
  output: companyOut,
  effects: ['read'],
  execute: (i, ctx) => read(ctx, (s) => toCompany(getCompany(s, i.id))),
})

const A03 = defineAction({
  id: 'M02.A03',
  moduleId: M,
  name: 'Search companies',
  description: 'Searches companies by name or domain text and owner. Use when: finding an account, listing a rep\'s accounts. Returns: a page of company summaries; empty list when nothing matches.',
  input: z.object({ query: z.string().trim().min(1).max(200).optional(), ownerId: idSchema.optional(), includeArchived: z.boolean().default(false), ...pageInput }).strict(),
  output: pageOutput(summary),
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      const where = ['workspace_id = ?', 'merged_into_id IS NULL']
      const params: string[] = [s.ws]
      if (!i.includeArchived) where.push('archived = 0')
      if (i.query) {
        where.push("(name LIKE ? ESCAPE '\\' OR domain LIKE ? ESCAPE '\\')")
        params.push(likeContains(i.query), likeContains(i.query))
      }
      if (i.ownerId) {
        where.push('owner_id = ?')
        params.push(i.ownerId)
      }
      return paginate(
        s,
        {
          select: 'id, name, domain, owner_id, version',
          from: 'companies',
          where: where.join(' AND '),
          params,
          order: 'name, id',
          map: (r) => ({ id: r.id as string, name: r.name as string, domain: r.domain as string | null, ownerId: r.owner_id as string | null, version: r.version as number }),
        },
        i,
      )
    }),
})

const A04 = defineAction({
  id: 'M02.A04',
  moduleId: M,
  name: 'Update company details',
  description: 'Changes a company\'s name or domain. Use when: fixing a name, recording a new website domain. Returns: the updated company.',
  input: z.object({ id: idSchema, expectedVersion, name: shortText.optional(), domain: domainSchema.nullable().optional() }).strict(),
  output: companyOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getCompany(s, i.id)
      const patch: { name?: string; domain?: string | null } = {}
      if (i.name !== undefined) patch.name = i.name
      if (i.domain !== undefined) patch.domain = i.domain
      if (Object.keys(patch).length === 0) fail('invalid_input', 'Provide at least one field to change')
      if (i.domain) assertDomainFree(s, i.domain, c.id)
      const u = updateRow(s.repos.companies, c, i.expectedVersion, patch)
      logActivity(s, { kind: 'company.updated', entityType: 'company', entityId: c.id, summary: 'Company details updated' })
      return toCompany(u)
    }),
})

const A05 = defineAction({
  id: 'M02.A05',
  moduleId: M,
  name: 'Archive company',
  description: 'Archives a company so it leaves searches. Contacts keep their link. Use when: hiding a closed account. Returns: the archived company.',
  input: z.object({ id: idSchema, expectedVersion }).strict(),
  output: companyOut,
  effects: ['destructive'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getCompany(s, i.id)
      if (c.archived) fail('invalid_state', `Company is already archived (id: ${c.id})`)
      const u = updateRow(s.repos.companies, c, i.expectedVersion, { archived: true })
      logActivity(s, { kind: 'company.archived', entityType: 'company', entityId: c.id, summary: 'Company archived' })
      return toCompany(u)
    }),
})

const linkOut = z.object({ companyId: z.string().nullable(), contactId: z.string(), contactVersion: z.number().int(), changed: z.boolean() }).strict()

const A06 = defineAction({
  id: 'M02.A06',
  moduleId: M,
  name: 'Link contact to company',
  description: 'Sets a contact\'s company. A contact has one company, so an existing link is replaced. Use when: adding a person to an account. Returns: the link and whether it changed.',
  input: z.object({ companyId: idSchema, contactId: idSchema, expectedVersion }).strict(),
  output: linkOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const co = getCompany(s, i.companyId)
      if (co.archived) fail('invalid_state', `Company is archived (id: ${co.id})`)
      const c = getContactOf(s, i.contactId)
      if (c.companyId === co.id) return { companyId: co.id, contactId: c.id, contactVersion: c.version, changed: false }
      const u = updateRow(s.repos.contacts, c, i.expectedVersion, { companyId: co.id })
      logActivity(s, { kind: 'contact.company_linked', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact linked to a company' })
      return { companyId: co.id, contactId: c.id, contactVersion: u.version, changed: true }
    }),
})

const A07 = defineAction({
  id: 'M02.A07',
  moduleId: M,
  name: 'Unlink contact from company',
  description: 'Removes a contact from a company it is linked to. Use when: a person leaves an account. Returns: the contact with no company.',
  input: z.object({ companyId: idSchema, contactId: idSchema, expectedVersion }).strict(),
  output: linkOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      getCompany(s, i.companyId)
      const c = getContactOf(s, i.contactId)
      if (c.companyId !== i.companyId) fail('invalid_state', `Contact is not linked to this company (id: ${c.id})`)
      const u = updateRow(s.repos.contacts, c, i.expectedVersion, { companyId: null })
      logActivity(s, { kind: 'contact.company_unlinked', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact unlinked from a company' })
      return { companyId: null, contactId: c.id, contactVersion: u.version, changed: true }
    }),
})

const A08 = defineAction({
  id: 'M02.A08',
  moduleId: M,
  name: 'Assign account manager',
  description: 'Sets or clears the account manager of a company. The manager must be an active user. Use when: assigning a rep to an account. Returns: the updated company.',
  input: z.object({ id: idSchema, userId: idSchema.nullable(), expectedVersion }).strict(),
  output: companyOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getCompany(s, i.id)
      if (i.userId) assertActiveUser(s, i.userId, 'Account manager')
      const u = updateRow(s.repos.companies, c, i.expectedVersion, { accountManagerId: i.userId })
      logActivity(s, { kind: 'company.manager_changed', entityType: 'company', entityId: c.id, summary: 'Account manager changed' })
      return toCompany(u)
    }),
})

const mergeOut = z.object({ survivor: companyOut, source: companyOut, repointed: z.record(z.string(), z.number().int()), filledFields: z.array(z.string()) }).strict()

const A09 = defineAction({
  id: 'M02.A09',
  moduleId: M,
  name: 'Merge duplicate companies',
  description: 'Merges a duplicate company into a survivor and moves its contacts, opportunities, invoices, notes and tags. Use when: two accounts are the same organisation. Returns: the survivor, the archived source and moved counts.',
  input: z.object({ sourceId: idSchema, targetId: idSchema, expectedVersions: z.object({ source: z.number().int().min(1).optional(), target: z.number().int().min(1).optional() }).strict().optional() }).strict(),
  output: mergeOut,
  effects: ['destructive'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      if (i.sourceId === i.targetId) fail('invalid_state', `A company cannot be merged into itself (id: ${i.sourceId})`)
      const source = getCompany(s, i.sourceId)
      const target = getCompany(s, i.targetId)
      if (target.archived) fail('invalid_state', `The target company is archived (id: ${target.id})`)
      const repointed: Record<string, number> = {}
      for (const t of ['contacts', 'opportunities', 'invoices']) repointed[t] = repointColumn(s, t, 'company_id', source.id, target.id)
      Object.assign(repointed, repointPolymorphic(s, 'company', source.id, target.id))
      const fill: Record<string, string> = {}
      for (const k of ['domain', 'ownerId', 'accountManagerId'] as const) {
        if (!target[k] && source[k]) fill[k] = source[k] as string
      }
      const src = updateRow(s.repos.companies, source, i.expectedVersions?.source, { archived: true, mergedIntoId: target.id, ...(fill.domain ? { domain: null } : {}) })
      const survivor = updateRow(s.repos.companies, target, i.expectedVersions?.target, fill)
      logActivity(s, { kind: 'company.merged', entityType: 'company', entityId: target.id, summary: 'Duplicate company merged in' })
      return { survivor: toCompany(survivor), source: toCompany(src), repointed, filledFields: Object.keys(fill) }
    }),
})

const contactItem = z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), ownerId: z.string().nullable(), version: z.number().int() }).strict()

const A10 = defineAction({
  id: 'M02.A10',
  moduleId: M,
  name: 'List company contacts',
  description: 'Lists the contacts linked to a company. Use when: seeing who works at an account. Returns: a page of contact summaries; empty list when none are linked.',
  input: z.object({ companyId: idSchema, includeArchived: z.boolean().default(false), ...pageInput }).strict(),
  output: pageOutput(contactItem),
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      getCompany(s, i.companyId)
      return paginate(
        s,
        {
          select: 'id, first_name, last_name, email, owner_id, version',
          from: 'contacts',
          where: `workspace_id = ? AND company_id = ? AND merged_into_id IS NULL${i.includeArchived ? '' : ' AND archived = 0'}`,
          params: [s.ws, i.companyId],
          order: 'last_name, first_name, id',
          map: (r) => ({ id: r.id as string, name: `${r.first_name as string} ${r.last_name as string}`, email: r.email as string | null, ownerId: r.owner_id as string | null, version: r.version as number }),
        },
        i,
      )
    }),
})

export default defineModule({
  id: M,
  name: 'Companies',
  description: 'Organisations contacts belong to: create, find, update, merge and review companies.',
  actions: [A01, A02, A03, A04, A05, A06, A07, A08, A09, A10],
})

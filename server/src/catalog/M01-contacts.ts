import { z } from 'zod'
import type { Contact } from '../domain/types.js'
import { RELATIONSHIP_TYPES } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { repointColumn, repointPolymorphic } from './_shared/contactMerge.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { readJson, writeJson } from './_shared/json.js'
import { likeContains, paginate } from './_shared/page.js'
import { emailSchema, expectedVersion, idSchema, pageInput, pageOutput, phoneSchema, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'

const M = 'M01'
const prefsSchema = z.object({ email: z.boolean().optional(), sms: z.boolean().optional(), phone: z.boolean().optional() }).strict()
type Prefs = z.infer<typeof prefsSchema>

const contactOut = z
  .object({
    id: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    companyId: z.string().nullable(),
    ownerId: z.string().nullable(),
    marketingOptIn: z.boolean(),
    archived: z.boolean(),
    communicationPreferences: prefsSchema,
    mergedIntoId: z.string().nullable(),
    version: z.number().int(),
  })
  .strict()

const toContact = (c: Contact): z.infer<typeof contactOut> => ({
  id: c.id,
  firstName: c.firstName,
  lastName: c.lastName,
  email: c.email,
  phone: c.phone,
  companyId: c.companyId,
  ownerId: c.ownerId,
  marketingOptIn: c.marketingOptIn,
  archived: c.archived,
  communicationPreferences: readJson(prefsSchema, c.communicationPreferences, {}),
  mergedIntoId: c.mergedIntoId,
  version: c.version,
})

/** A merged-away contact behaves as if it does not exist. */
function getContact(s: Scope, id: string): Contact {
  const c = mustFind(s.repos.contacts, id, 'Contact')
  if (c.mergedIntoId) fail('not_found', `Contact not found (id: ${id})`)
  return c
}

function assertActiveUser(s: Scope, id: string): void {
  const u = s.repos.users.get(id)
  if (!u || !u.active) fail('invalid_reference', `Owner must be an active user (id: ${id})`)
}

function assertCompany(s: Scope, id: string): void {
  const c = s.repos.companies.get(id)
  if (!c || c.mergedIntoId) fail('invalid_reference', `Company does not exist (id: ${id})`)
}

function assertEmailFree(s: Scope, email: string, exceptId: string | null): void {
  const hit = s.db.get<{ id: string }>(
    'SELECT id FROM contacts WHERE workspace_id = ? AND lower(email) = lower(?) AND merged_into_id IS NULL AND id <> ? ORDER BY id LIMIT 1',
    s.ws,
    email,
    exceptId ?? '',
  )
  if (hit) fail('duplicate', `Contact already exists (id: ${hit.id})`)
}

const searchItem = z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), companyId: z.string().nullable(), ownerId: z.string().nullable(), version: z.number().int() }).strict()

const A01 = defineAction({
  id: 'M01.A01',
  moduleId: M,
  name: 'Create contact',
  description: 'Creates a contact. Use when: adding a new person, saving a caller. Requires: first name, last name, and an email or phone. Returns: the new contact; a duplicate email fails with reason duplicate.',
  input: z
    .object({
      firstName: shortText,
      lastName: shortText,
      email: emailSchema.optional(),
      phone: phoneSchema.optional(),
      companyId: idSchema.optional(),
      ownerId: idSchema.optional(),
      marketingOptIn: z.boolean().default(false),
    })
    .strict(),
  output: contactOut,
  effects: ['write'],
  resolvers: { ownerId: 'M48.A03' },
  verify: {
    readActionId: 'M01.A02',
    readInput: (o) => ({ id: o.id }),
    compare: ['firstName', 'lastName', 'email', 'phone', 'companyId', 'ownerId'],
    findExisting: {
      readActionId: 'M01.A03',
      readInput: (a) => (a.email ? { query: a.email, limit: 10 } : undefined),
      pick: (o, a) => o.items?.find((c: { email: string | null }) => c.email?.toLowerCase() === String(a.email).toLowerCase())?.id,
    },
  },
  execute: (i, ctx) =>
    write(ctx, (s) => {
      if (!i.email && !i.phone) fail('invalid_input', 'An email or a phone number is required')
      if (i.email) assertEmailFree(s, i.email, null)
      if (i.companyId) assertCompany(s, i.companyId)
      if (i.ownerId) assertActiveUser(s, i.ownerId)
      const c = s.repos.contacts.insert({
        id: s.newId('contact'),
        firstName: i.firstName,
        lastName: i.lastName,
        email: i.email ?? null,
        phone: i.phone ?? null,
        companyId: i.companyId ?? null,
        ownerId: i.ownerId ?? null,
        marketingOptIn: i.marketingOptIn,
        archived: false,
      })
      logActivity(s, { kind: 'contact.created', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact created' })
      return toContact(c)
    }),
})

const A02 = defineAction({
  id: 'M01.A02',
  moduleId: M,
  name: 'Get contact details',
  description: 'Returns one contact with its owner, company and preferences. Use when: opening a contact, checking an owner. Returns: the full contact.',
  input: z.object({ id: idSchema }).strict(),
  output: contactOut,
  effects: ['read'],
  execute: (i, ctx) => read(ctx, (s) => toContact(getContact(s, i.id))),
})

const A03 = defineAction({
  id: 'M01.A03',
  moduleId: M,
  name: 'Search contacts',
  description: 'Searches contacts by name or email text, company, owner or tag. Use when: finding a person, listing a rep\'s contacts. Returns: a page of contact summaries; empty list when nothing matches.',
  input: z
    .object({
      query: z.string().trim().min(1).max(200).optional(),
      companyId: idSchema.optional(),
      ownerId: idSchema.optional(),
      tagId: idSchema.optional(),
      includeArchived: z.boolean().default(false),
      ...pageInput,
    })
    .strict(),
  output: pageOutput(searchItem),
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      const where = ['c.workspace_id = ?', 'c.merged_into_id IS NULL']
      const params: (string | number)[] = [s.ws]
      if (!i.includeArchived) where.push('c.archived = 0')
      if (i.query) {
        where.push("((c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\')")
        params.push(likeContains(i.query), likeContains(i.query))
      }
      if (i.companyId) {
        where.push('c.company_id = ?')
        params.push(i.companyId)
      }
      if (i.ownerId) {
        where.push('c.owner_id = ?')
        params.push(i.ownerId)
      }
      if (i.tagId) {
        where.push("c.id IN (SELECT entity_id FROM tag_assignments WHERE workspace_id = ? AND tag_id = ? AND entity_type = 'contact')")
        params.push(s.ws, i.tagId)
      }
      return paginate(
        s,
        {
          select: 'c.id, c.first_name, c.last_name, c.email, c.company_id, c.owner_id, c.version',
          from: 'contacts c',
          where: where.join(' AND '),
          params,
          order: 'c.last_name, c.first_name, c.id',
          map: (r) => ({
            id: r.id as string,
            name: `${r.first_name as string} ${r.last_name as string}`,
            email: r.email as string | null,
            companyId: r.company_id as string | null,
            ownerId: r.owner_id as string | null,
            version: r.version as number,
          }),
        },
        i,
      )
    }),
})

const A04 = defineAction({
  id: 'M01.A04',
  moduleId: M,
  name: 'Update contact details',
  description: 'Changes a contact\'s name, email, phone or company. Use when: fixing a typo, recording a new number, moving a person to another company. Returns: the updated contact.',
  input: z
    .object({
      id: idSchema,
      expectedVersion,
      firstName: shortText.optional(),
      lastName: shortText.optional(),
      email: emailSchema.nullable().optional(),
      phone: phoneSchema.nullable().optional(),
      companyId: idSchema.nullable().optional(),
    })
    .strict(),
  output: contactOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getContact(s, i.id)
      const { id: _id, expectedVersion: ev, ...fields } = i
      void _id
      const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
      if (Object.keys(patch).length === 0) fail('invalid_input', 'Provide at least one field to change')
      const email = i.email === undefined ? c.email : i.email
      const phone = i.phone === undefined ? c.phone : i.phone
      if (!email && !phone) fail('invalid_state', 'A contact needs an email or a phone number')
      if (i.email) assertEmailFree(s, i.email, c.id)
      if (i.companyId) assertCompany(s, i.companyId)
      const updated = updateRow(s.repos.contacts, c, ev, patch)
      logActivity(s, { kind: 'contact.updated', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact details updated' })
      return toContact(updated)
    }),
})

const A05 = defineAction({
  id: 'M01.A05',
  moduleId: M,
  name: 'Archive contact',
  description: 'Archives a contact so it leaves searches. Use when: hiding a stale contact, cleaning the list. Returns: the archived contact.',
  input: z.object({ id: idSchema, expectedVersion }).strict(),
  output: contactOut,
  effects: ['destructive'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getContact(s, i.id)
      if (c.archived) fail('invalid_state', `Contact is already archived (id: ${c.id})`)
      const u = updateRow(s.repos.contacts, c, i.expectedVersion, { archived: true })
      logActivity(s, { kind: 'contact.archived', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact archived' })
      return toContact(u)
    }),
})

const mergeOut = z
  .object({ survivor: contactOut, source: contactOut, repointed: z.record(z.string(), z.number().int()), filledFields: z.array(z.string()) })
  .strict()

const A06 = defineAction({
  id: 'M01.A06',
  moduleId: M,
  name: 'Merge duplicate contacts',
  description: 'Merges a duplicate contact into a survivor and moves all its records. Use when: two entries are the same person. Returns: the survivor, the archived source and moved record counts.',
  input: z
    .object({ sourceId: idSchema, targetId: idSchema, expectedVersions: z.object({ source: z.number().int().min(1).optional(), target: z.number().int().min(1).optional() }).strict().optional() })
    .strict(),
  output: mergeOut,
  effects: ['destructive'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      if (i.sourceId === i.targetId) fail('invalid_state', `A contact cannot be merged into itself (id: ${i.sourceId})`)
      const source = getContact(s, i.sourceId)
      const target = getContact(s, i.targetId)
      if (target.archived) fail('invalid_state', `The target contact is archived (id: ${target.id})`)
      const repointed: Record<string, number> = {}
      for (const t of ['leads', 'tasks', 'opportunities', 'crm_conversations', 'emails', 'appointments', 'invoices', 'activity_events']) {
        repointed[t] = repointColumn(s, t, 'contact_id', source.id, target.id)
      }
      // Relationships: both sides, dropping self-links and duplicates.
      let rel = 0
      for (const r of s.repos.contactRelationships.list({ where: { contactId: source.id } })) {
        const other = r.relatedContactId
        const dupe = other === target.id || s.repos.contactRelationships.find({ contactId: target.id, relatedContactId: other, type: r.type })
        if (dupe) s.db.run('DELETE FROM contact_relationships WHERE workspace_id = ? AND id = ?', s.ws, r.id)
        else {
          s.db.run('UPDATE contact_relationships SET contact_id = ? WHERE workspace_id = ? AND id = ?', target.id, s.ws, r.id)
          rel++
        }
      }
      for (const r of s.repos.contactRelationships.list({ where: { relatedContactId: source.id } })) {
        const other = r.contactId
        const dupe = other === target.id || s.repos.contactRelationships.find({ contactId: other, relatedContactId: target.id, type: r.type })
        if (dupe) s.db.run('DELETE FROM contact_relationships WHERE workspace_id = ? AND id = ?', s.ws, r.id)
        else {
          s.db.run('UPDATE contact_relationships SET related_contact_id = ? WHERE workspace_id = ? AND id = ?', target.id, s.ws, r.id)
          rel++
        }
      }
      repointed.contact_relationships = rel
      Object.assign(repointed, repointPolymorphic(s, 'contact', source.id, target.id))

      const fill: Record<string, string> = {}
      for (const k of ['ownerId', 'companyId', 'phone', 'email'] as const) {
        if (!target[k] && source[k]) fill[k] = source[k] as string
      }
      const filledFields = Object.keys(fill)
      const src = updateRow(s.repos.contacts, source, i.expectedVersions?.source, { archived: true, mergedIntoId: target.id })
      const survivor = updateRow(s.repos.contacts, target, i.expectedVersions?.target, fill)
      logActivity(s, { kind: 'contact.merged', entityType: 'contact', entityId: target.id, contactId: target.id, summary: 'Duplicate contact merged in' })
      return { survivor: toContact(survivor), source: toContact(src), repointed, filledFields }
    }),
})

const A07 = defineAction({
  id: 'M01.A07',
  moduleId: M,
  name: 'Assign contact owner',
  description: 'Sets or clears the owner of a contact. The owner must be an active user. Use when: handing a contact to a rep, reassigning after leave. Returns: the updated contact.',
  input: z.object({ id: idSchema, ownerId: idSchema.nullable(), expectedVersion }).strict(),
  output: contactOut,
  effects: ['write'],
  resolvers: { ownerId: 'M48.A03' },
  verify: { readActionId: 'M01.A02', readInput: (o) => ({ id: o.id }), compare: ['ownerId'] },
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getContact(s, i.id)
      if (i.ownerId) assertActiveUser(s, i.ownerId)
      const u = updateRow(s.repos.contacts, c, i.expectedVersion, { ownerId: i.ownerId })
      logActivity(s, { kind: 'contact.owner_changed', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Contact owner changed' })
      return toContact(u)
    }),
})

const A08 = defineAction({
  id: 'M01.A08',
  moduleId: M,
  name: 'Set communication preferences',
  description: 'Sets which channels a contact accepts and the marketing opt-in. Use when: a contact opts out of email, allows SMS. Returns: the updated contact.',
  input: z
    .object({ id: idSchema, expectedVersion, email: z.boolean().optional(), sms: z.boolean().optional(), phone: z.boolean().optional(), marketingOptIn: z.boolean().optional() })
    .strict(),
  output: contactOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      const c = getContact(s, i.id)
      const given: Prefs = {}
      for (const k of ['email', 'sms', 'phone'] as const) if (i[k] !== undefined) given[k] = i[k]
      if (Object.keys(given).length === 0 && i.marketingOptIn === undefined) fail('invalid_input', 'Provide at least one preference')
      const prefs = { ...readJson(prefsSchema, c.communicationPreferences, {}), ...given }
      const u = updateRow(s.repos.contacts, c, i.expectedVersion, {
        communicationPreferences: writeJson(prefs),
        marketingOptIn: i.marketingOptIn ?? c.marketingOptIn,
      })
      logActivity(s, { kind: 'contact.preferences_changed', entityType: 'contact', entityId: c.id, contactId: c.id, summary: 'Communication preferences changed' })
      return toContact(u)
    }),
})

const relOut = z.object({ id: z.string(), contactId: z.string(), relatedContactId: z.string(), type: z.enum(RELATIONSHIP_TYPES), created: z.boolean() }).strict()

const A09 = defineAction({
  id: 'M01.A09',
  moduleId: M,
  name: 'Add contact relationship',
  description: 'Links two contacts with a relationship type. Repeating the same link changes nothing. Use when: recording a colleague, a referrer or a spouse. Returns: the relationship and whether it was new.',
  input: z.object({ contactId: idSchema, relatedContactId: idSchema, type: z.enum(RELATIONSHIP_TYPES) }).strict(),
  output: relOut,
  effects: ['write'],
  execute: (i, ctx) =>
    write(ctx, (s) => {
      if (i.contactId === i.relatedContactId) fail('invalid_input', 'A contact cannot be related to itself')
      getContact(s, i.contactId)
      const other = s.repos.contacts.get(i.relatedContactId)
      if (!other || other.mergedIntoId) fail('invalid_reference', `Related contact does not exist (id: ${i.relatedContactId})`)
      const existing = s.repos.contactRelationships.find({ contactId: i.contactId, relatedContactId: i.relatedContactId, type: i.type })
      if (existing) return { id: existing.id, contactId: i.contactId, relatedContactId: i.relatedContactId, type: i.type, created: false }
      const r = s.repos.contactRelationships.insert({ id: s.newId('rel'), contactId: i.contactId, relatedContactId: i.relatedContactId, type: i.type })
      logActivity(s, { kind: 'contact.relationship_added', entityType: 'contact', entityId: i.contactId, contactId: i.contactId, summary: `Relationship added: ${i.type}` })
      return { id: r.id, contactId: r.contactId, relatedContactId: r.relatedContactId, type: r.type, created: true }
    }),
})

const timelineItem = z
  .object({
    id: z.string(),
    kind: z.string(),
    summary: z.string(),
    occurredAt: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    title: z.string().nullable(),
    status: z.string().nullable(),
  })
  .strict()

const A10 = defineAction({
  id: 'M01.A10',
  moduleId: M,
  name: 'View contact activity timeline',
  description: 'Lists activity on a contact, newest first, with the title and status of each note, task, lead or opportunity. Use when: reviewing history before a call. Returns: a page of timeline events.',
  input: z.object({ contactId: idSchema, ...pageInput }).strict(),
  output: pageOutput(timelineItem),
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      getContact(s, i.contactId)
      const page = paginate(
        s,
        {
          select: 'id, kind, summary, occurred_at, entity_type, entity_id',
          from: 'activity_events',
          where: 'workspace_id = ? AND contact_id = ?',
          params: [s.ws, i.contactId],
          order: 'occurred_at DESC, id DESC',
          map: (r) => ({ id: r.id as string, kind: r.kind as string, summary: r.summary as string, occurredAt: r.occurred_at as string, entityType: r.entity_type as string, entityId: r.entity_id as string }),
        },
        i,
      )
      // One batched lookup per entity type, no per-row queries.
      const ids = (t: string): string[] => [...new Set(page.items.filter((e) => e.entityType === t).map((e) => e.entityId))]
      const lookup = (table: string, cols: string, t: string): Map<string, { title: string | null; status: string | null }> => {
        const list = ids(t)
        const m = new Map<string, { title: string | null; status: string | null }>()
        if (!list.length) return m
        const rows = s.db.all<{ id: string; title: string | null; status: string | null }>(
          `SELECT id, ${cols} FROM ${table} WHERE workspace_id = ? AND id IN (${list.map(() => '?').join(',')})`,
          s.ws,
          ...list,
        )
        for (const r of rows) m.set(r.id, { title: r.title, status: r.status })
        return m
      }
      const by: Record<string, Map<string, { title: string | null; status: string | null }>> = {
        note: lookup('notes', "COALESCE(title, substr(body, 1, 60)) AS title, NULL AS status", 'note'),
        task: lookup('tasks', 'title, status', 'task'),
        lead: lookup('leads', "'Lead ' || id AS title, status", 'lead'),
        opportunity: lookup('opportunities', 'name AS title, status', 'opportunity'),
        contact: lookup('contacts', "first_name || ' ' || last_name AS title, NULL AS status", 'contact'),
      }
      return { ...page, items: page.items.map((e) => ({ ...e, title: by[e.entityType]?.get(e.entityId)?.title ?? null, status: by[e.entityType]?.get(e.entityId)?.status ?? null })) }
    }),
})

export default defineModule({
  id: M,
  name: 'Contacts',
  description: 'People the business deals with: create, find, update, merge and review contacts.',
  actions: [A01, A02, A03, A04, A05, A06, A07, A08, A09, A10],
})

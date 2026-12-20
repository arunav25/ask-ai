import { z } from 'zod'
import { ENTITY_TYPES, type Note } from '../domain/types.js'
import type { SqlValue } from '../storage/db.js'
import { defineAction, defineModule } from '../registry/types.js'
import { logActivity } from './_shared/activity.js'
import { mustExist } from './_shared/entities.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { expectedVersion, idSchema, longText, pageInput, pageOutput, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'

const MOD = 'M07'
const entityType = z.enum(ENTITY_TYPES)
const link = z.object({ entityType, entityId: idSchema }).strict()
type Link = z.output<typeof link>

const noteOut = z
  .object({
    id: z.string(),
    title: z.string().nullable(),
    body: z.string(),
    pinned: z.boolean(),
    authorId: z.string().nullable(),
    links: z.array(link),
    revision: z.number().int(),
    version: z.number().int(),
  })
  .strict()

const getNote = (s: Scope, id: string): Note => mustFind(s.repos.notes, id, 'Note')

function linksOf(s: Scope, noteId: string): Link[] {
  return s.db
    .all<{ entity_type: Link['entityType']; entity_id: string }>(
      'SELECT entity_type, entity_id FROM note_links WHERE workspace_id = ? AND note_id = ? ORDER BY entity_type, entity_id',
      s.ws,
      noteId,
    )
    .map((r) => ({ entityType: r.entity_type, entityId: r.entity_id }))
}

function latestRevision(s: Scope, noteId: string): number {
  return s.db.get<{ r: number | null }>('SELECT MAX(revision) AS r FROM note_revisions WHERE workspace_id = ? AND note_id = ?', s.ws, noteId)?.r ?? 0
}

function toOut(s: Scope, n: Note): z.output<typeof noteOut> {
  return { id: n.id, title: n.title, body: n.body, pinned: n.pinned, authorId: n.authorId, links: linksOf(s, n.id), revision: latestRevision(s, n.id), version: n.version }
}

function writeRevision(s: Scope, n: Note): void {
  const editor = s.repos.users.get(s.ctx.actor.id) ? s.ctx.actor.id : null
  s.repos.noteRevisions.insert({ id: s.newId('rev'), noteId: n.id, revision: latestRevision(s, n.id) + 1, title: n.title, body: n.body, editedBy: editor })
}

/** A note touches the timeline of every contact it is attached to. */
function logForContact(s: Scope, noteId: string, l: Link, kind: string, summary: string): void {
  if (l.entityType === 'contact') logActivity(s, { kind, entityType: 'note', entityId: noteId, contactId: l.entityId, summary })
}

function setPinned(s: Scope, id: string, pinned: boolean, ev: number | undefined) {
  const n = getNote(s, id)
  if (n.pinned === pinned) return toOut(s, n)
  return toOut(s, updateRow(s.repos.notes, n, ev, { pinned }))
}

const noteId = { noteId: idSchema }
const target = { noteId: idSchema, entityType, entityId: idSchema }

/** Idempotent. Returns true when a new link was written. */
function addLink(s: Scope, noteId: string, l: Link): boolean {
  if (s.repos.noteLinks.find({ noteId, entityType: l.entityType, entityId: l.entityId })) return false
  s.repos.noteLinks.insert({ id: s.newId('nl'), noteId, entityType: l.entityType, entityId: l.entityId })
  return true
}

export default defineModule({
  id: MOD,
  name: 'Notes',
  description: 'Free-text notes with revision history, pinning and links to contacts, companies, leads, opportunities and tasks.',
  actions: [
    defineAction({
      id: 'M07.A01',
      moduleId: MOD,
      name: 'Create note',
      description: 'Creates a note, optionally attached to records. Use when: logging a call, saving meeting notes. Returns: the note with its links and revision 1.',
      input: z.object({ title: shortText.optional(), body: longText.min(1), links: z.array(link).max(10).default([]) }).strict(),
      output: noteOut,
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          for (const l of input.links) mustExist(s, l.entityType, l.entityId)
          const author = s.repos.users.get(ctx.actor.id) ? ctx.actor.id : null
          const n = s.repos.notes.insert({ id: s.newId('note'), title: input.title ?? null, body: input.body, authorId: author })
          writeRevision(s, n)
          for (const l of input.links) {
            if (addLink(s, n.id, l)) logForContact(s, n.id, l, 'note.created', 'Note added')
          }
          return toOut(s, n)
        }),
    }),
    defineAction({
      id: 'M07.A02',
      moduleId: MOD,
      name: 'Get note',
      description: 'Reads one note with its links. Use when: opening a note, checking what it is attached to. Returns: the full note and latest revision number.',
      input: z.object(noteId).strict(),
      output: noteOut,
      effects: ['read'],
      execute: (input, ctx) => read(ctx, (s) => toOut(s, getNote(s, input.noteId))),
    }),
    defineAction({
      id: 'M07.A03',
      moduleId: MOD,
      name: 'Search notes',
      description: 'Finds notes by text, attached record or pinned flag. Use when: looking up what was discussed, listing a contact notes. Returns: a page of note summaries, pinned first then newest.',
      input: z
        .object({ query: z.string().trim().min(1).max(200).optional(), entityType: entityType.optional(), entityId: idSchema.optional(), pinned: z.boolean().optional(), ...pageInput })
        .strict()
        .refine((i) => (i.entityType === undefined) === (i.entityId === undefined), { message: 'entityType and entityId go together', path: ['entityId'] }),
      output: pageOutput(
        z.object({ id: z.string(), title: z.string().nullable(), excerpt: z.string(), pinned: z.boolean(), createdAt: z.string(), version: z.number().int() }).strict(),
      ),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          const w = ['n.workspace_id = ?']
          const p: SqlValue[] = [s.ws]
          if (input.query) {
            w.push("(n.title LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\')")
            p.push(likeContains(input.query), likeContains(input.query))
          }
          if (input.pinned !== undefined) {
            w.push('n.pinned = ?')
            p.push(input.pinned ? 1 : 0)
          }
          if (input.entityType && input.entityId) {
            w.push('EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id AND l.workspace_id = n.workspace_id AND l.entity_type = ? AND l.entity_id = ?)')
            p.push(input.entityType, input.entityId)
          }
          return paginate(
            s,
            {
              select: 'n.id, n.title, substr(n.body, 1, 120) AS excerpt, n.pinned, n.created_at, n.version',
              from: 'notes n',
              where: w.join(' AND '),
              params: p,
              order: 'n.pinned DESC, n.created_at DESC, n.id',
              map: (r) => ({ id: r.id as string, title: r.title as string | null, excerpt: r.excerpt as string, pinned: r.pinned === 1, createdAt: r.created_at as string, version: r.version as number }),
            },
            input,
          )
        }),
    }),
    defineAction({
      id: 'M07.A04',
      moduleId: MOD,
      name: 'Update note',
      description: 'Edits the title or body and records a new revision. Identical content changes nothing. Use when: correcting or extending a note. Returns: the updated note.',
      input: z
        .object({ ...noteId, title: shortText.nullable().optional(), body: longText.min(1).optional(), expectedVersion })
        .strict()
        .refine((i) => i.title !== undefined || i.body !== undefined, { message: 'provide title or body', path: ['body'] }),
      output: noteOut,
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const n = getNote(s, input.noteId)
          const title = input.title === undefined ? n.title : input.title
          const body = input.body ?? n.body
          if (title === n.title && body === n.body) {
            if (input.expectedVersion !== undefined && input.expectedVersion !== n.version) {
              fail('version_conflict', `Version conflict (expected ${input.expectedVersion}, current ${n.version})`)
            }
            return toOut(s, n)
          }
          const updated = updateRow(s.repos.notes, n, input.expectedVersion, { title, body })
          writeRevision(s, updated)
          for (const l of linksOf(s, n.id)) logForContact(s, n.id, l, 'note.updated', 'Note edited')
          return toOut(s, updated)
        }),
    }),
    defineAction({
      id: 'M07.A05',
      moduleId: MOD,
      name: 'Delete note',
      description: 'Permanently deletes a note with its revisions, links and tags. Use when: removing a wrong or private note. Returns: counts of removed rows.',
      input: z.object(noteId).strict(),
      output: z.object({ noteId: z.string(), deleted: z.literal(true), revisionsRemoved: z.number().int(), linksRemoved: z.number().int() }).strict(),
      effects: ['destructive'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const n = getNote(s, input.noteId)
          const revisionsRemoved = s.db.run('DELETE FROM note_revisions WHERE workspace_id = ? AND note_id = ?', s.ws, n.id).changes
          const linksRemoved = s.db.run('DELETE FROM note_links WHERE workspace_id = ? AND note_id = ?', s.ws, n.id).changes
          s.db.run("DELETE FROM tag_assignments WHERE workspace_id = ? AND entity_type = 'note' AND entity_id = ?", s.ws, n.id)
          s.db.run("DELETE FROM activity_events WHERE workspace_id = ? AND entity_type = 'note' AND entity_id = ?", s.ws, n.id)
          s.db.run('DELETE FROM notes WHERE workspace_id = ? AND id = ?', s.ws, n.id)
          return { noteId: n.id, deleted: true as const, revisionsRemoved, linksRemoved }
        }),
    }),
    defineAction({
      id: 'M07.A06',
      moduleId: MOD,
      name: 'Attach note to record',
      description: 'Links a note to a contact, company, lead, opportunity or task. Attaching twice keeps one link. Use when: sharing a note with another record. Returns: the note links.',
      input: z.object(target).strict(),
      output: z.object({ noteId: z.string(), attached: z.boolean(), links: z.array(link) }).strict(),
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const n = getNote(s, input.noteId)
          mustExist(s, input.entityType, input.entityId)
          const l = { entityType: input.entityType, entityId: input.entityId }
          const attached = addLink(s, n.id, l)
          if (attached) logForContact(s, n.id, l, 'note.attached', 'Note attached')
          return { noteId: n.id, attached, links: linksOf(s, n.id) }
        }),
    }),
    defineAction({
      id: 'M07.A07',
      moduleId: MOD,
      name: 'Detach note from record',
      description: 'Removes the link between a note and a record. Detaching a missing link changes nothing. Use when: a note was attached by mistake. Returns: the remaining links.',
      input: z.object(target).strict(),
      output: z.object({ noteId: z.string(), detached: z.boolean(), links: z.array(link) }).strict(),
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const n = getNote(s, input.noteId)
          const detached =
            s.db.run('DELETE FROM note_links WHERE workspace_id = ? AND note_id = ? AND entity_type = ? AND entity_id = ?', s.ws, n.id, input.entityType, input.entityId).changes > 0
          return { noteId: n.id, detached, links: linksOf(s, n.id) }
        }),
    }),
    defineAction({
      id: 'M07.A08',
      moduleId: MOD,
      name: 'Pin note',
      description: 'Pins a note so it lists first. Pinning a pinned note changes nothing. Use when: highlighting key context. Returns: the note.',
      input: z.object({ ...noteId, expectedVersion }).strict(),
      output: noteOut,
      effects: ['write'],
      execute: (input, ctx) => write(ctx, (s) => setPinned(s, input.noteId, true, input.expectedVersion)),
    }),
    defineAction({
      id: 'M07.A09',
      moduleId: MOD,
      name: 'Unpin note',
      description: 'Unpins a note. Unpinning an unpinned note changes nothing. Use when: a note is no longer key context. Returns: the note.',
      input: z.object({ ...noteId, expectedVersion }).strict(),
      output: noteOut,
      effects: ['write'],
      execute: (input, ctx) => write(ctx, (s) => setPinned(s, input.noteId, false, input.expectedVersion)),
    }),
    defineAction({
      id: 'M07.A10',
      moduleId: MOD,
      name: 'View note revision history',
      description: 'Lists the revisions of a note, oldest first. Use when: seeing how a note changed, recovering old text. Returns: a page of revisions with title, body and editor.',
      input: z.object({ ...noteId, ...pageInput }).strict(),
      output: pageOutput(
        z.object({ revision: z.number().int(), title: z.string().nullable(), body: z.string(), editedBy: z.string().nullable(), createdAt: z.string() }).strict(),
      ),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          const n = getNote(s, input.noteId)
          return paginate(
            s,
            {
              select: 'revision, title, body, edited_by, created_at',
              from: 'note_revisions',
              where: 'workspace_id = ? AND note_id = ?',
              params: [s.ws, n.id],
              order: 'revision',
              map: (r) => ({ revision: r.revision as number, title: r.title as string | null, body: r.body as string, editedBy: r.edited_by as string | null, createdAt: r.created_at as string }),
            },
            input,
          )
        }),
    }),
  ],
})

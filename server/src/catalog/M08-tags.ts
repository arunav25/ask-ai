import { z } from 'zod'
import { ENTITY_TYPES, type Tag } from '../domain/types.js'
import type { SqlValue } from '../storage/db.js'
import { defineAction, defineModule } from '../registry/types.js'
import { ENTITIES, mustExist } from './_shared/entities.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { expectedVersion, idSchema, pageInput, pageOutput } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'

const MOD = 'M08'
const entityType = z.enum(ENTITY_TYPES)
const tagName = z.string().trim().min(1).max(50)
const color = z.string().regex(/^#[0-9a-f]{6}$/, 'must be a lowercase hex color like #3366cc')
const tagId = { tagId: idSchema }

const tagOut = z.object({ id: z.string(), name: z.string(), color: z.string(), version: z.number().int() }).strict()
const toOut = (t: Tag): z.output<typeof tagOut> => ({ id: t.id, name: t.name, color: t.color, version: t.version })

const getTag = (s: Scope, id: string): Tag => mustFind(s.repos.tags, id, 'Tag')

/** Names are unique per workspace, ignoring case and outer spaces. */
function assertNameFree(s: Scope, name: string, selfId?: string): void {
  const hit = s.repos.tags.find({ nameKey: name.toLowerCase() })
  if (hit && hit.id !== selfId) fail('duplicate', `Tag already exists (id: ${hit.id})`)
}

const usage = (s: Scope, id: string): number => s.repos.tagAssignments.count({ tagId: id })

const target = { tagId: idSchema, entityType, entityId: idSchema }

export default defineModule({
  id: MOD,
  name: 'Tags',
  description: 'Workspace tags that label contacts, companies, leads, opportunities, tasks and notes.',
  actions: [
    defineAction({
      id: 'M08.A01',
      moduleId: MOD,
      name: 'Create tag',
      description: 'Creates a tag with a unique name and a color. Use when: adding a label such as VIP. Returns: the tag. Fails with duplicate when the name exists.',
      input: z.object({ name: tagName, color: color.default('#999999') }).strict(),
      output: tagOut,
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          assertNameFree(s, input.name)
          return toOut(s.repos.tags.insert({ id: s.newId('tag'), name: input.name, nameKey: input.name.toLowerCase(), color: input.color }))
        }),
    }),
    defineAction({
      id: 'M08.A02',
      moduleId: MOD,
      name: 'List tags',
      description: 'Lists tags, optionally filtered by name text. Use when: seeing available labels, finding a tag id. Returns: a page of tags ordered by name.',
      input: z.object({ query: z.string().trim().min(1).max(50).optional(), ...pageInput }).strict(),
      output: pageOutput(tagOut),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          const w = ['workspace_id = ?']
          const p: SqlValue[] = [s.ws]
          if (input.query) {
            w.push("name_key LIKE ? ESCAPE '\\'")
            p.push(likeContains(input.query.toLowerCase()))
          }
          return paginate(
            s,
            {
              select: 'id, name, color, version',
              from: 'tags',
              where: w.join(' AND '),
              params: p,
              order: 'name_key, id',
              map: (r) => ({ id: r.id as string, name: r.name as string, color: r.color as string, version: r.version as number }),
            },
            input,
          )
        }),
    }),
    defineAction({
      id: 'M08.A03',
      moduleId: MOD,
      name: 'Rename tag',
      description: 'Renames a tag. Use when: fixing a label name. Returns: the tag. Fails with duplicate when another tag has the name.',
      input: z.object({ ...tagId, name: tagName, expectedVersion }).strict(),
      output: tagOut,
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const t = getTag(s, input.tagId)
          assertNameFree(s, input.name, t.id)
          return toOut(updateRow(s.repos.tags, t, input.expectedVersion, { name: input.name, nameKey: input.name.toLowerCase() }))
        }),
    }),
    defineAction({
      id: 'M08.A04',
      moduleId: MOD,
      name: 'Set tag color',
      description: 'Sets the tag color as a lowercase hex value. Use when: restyling a label. Returns: the tag.',
      input: z.object({ ...tagId, color, expectedVersion }).strict(),
      output: tagOut,
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => toOut(updateRow(s.repos.tags, getTag(s, input.tagId), input.expectedVersion, { color: input.color }))),
    }),
    defineAction({
      id: 'M08.A05',
      moduleId: MOD,
      name: 'Delete unused tag',
      description: 'Deletes a tag that is applied to no record. Use when: cleaning up labels. Returns: the deleted id. Fails with invalid_state when the tag is in use.',
      input: z.object(tagId).strict(),
      output: z.object({ tagId: z.string(), deleted: z.literal(true) }).strict(),
      effects: ['destructive'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const t = getTag(s, input.tagId)
          const n = usage(s, t.id)
          if (n > 0) fail('invalid_state', `Tag is applied to ${n} record(s) (id: ${t.id})`)
          s.db.run('DELETE FROM tags WHERE workspace_id = ? AND id = ?', s.ws, t.id)
          return { tagId: t.id, deleted: true as const }
        }),
    }),
    defineAction({
      id: 'M08.A06',
      moduleId: MOD,
      name: 'Apply tag to record',
      description: 'Applies a tag to a contact, company, lead, opportunity, task or note. Applying twice keeps one assignment. Use when: labelling a record. Returns: whether it was newly applied.',
      input: z.object(target).strict(),
      output: z.object({ tagId: z.string(), entityType, entityId: z.string(), applied: z.boolean() }).strict(),
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const t = getTag(s, input.tagId)
          mustExist(s, input.entityType, input.entityId)
          const exists = s.repos.tagAssignments.find({ tagId: t.id, entityType: input.entityType, entityId: input.entityId })
          if (!exists) s.repos.tagAssignments.insert({ id: s.newId('ta'), tagId: t.id, entityType: input.entityType, entityId: input.entityId })
          return { tagId: t.id, entityType: input.entityType, entityId: input.entityId, applied: !exists }
        }),
    }),
    defineAction({
      id: 'M08.A07',
      moduleId: MOD,
      name: 'Remove tag from record',
      description: 'Removes a tag from a record. Removing a tag that is not applied changes nothing. Use when: a label no longer fits. Returns: whether it was removed.',
      input: z.object(target).strict(),
      output: z.object({ tagId: z.string(), entityType, entityId: z.string(), removed: z.boolean() }).strict(),
      effects: ['write'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          const t = getTag(s, input.tagId)
          const removed =
            s.db.run('DELETE FROM tag_assignments WHERE workspace_id = ? AND tag_id = ? AND entity_type = ? AND entity_id = ?', s.ws, t.id, input.entityType, input.entityId).changes > 0
          return { tagId: t.id, entityType: input.entityType, entityId: input.entityId, removed }
        }),
    }),
    defineAction({
      id: 'M08.A08',
      moduleId: MOD,
      name: 'List records with tag',
      description: 'Lists records carrying a tag across modules, optionally one record type. Use when: finding all VIP records. Returns: a page of type, id and title ordered by type then title.',
      input: z.object({ ...tagId, entityType: entityType.optional(), ...pageInput }).strict(),
      output: pageOutput(z.object({ entityType, entityId: z.string(), title: z.string() }).strict()),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          const t = getTag(s, input.tagId)
          const rows = s.db.all<{ entity_type: z.output<typeof entityType>; entity_id: string }>(
            `SELECT entity_type, entity_id FROM tag_assignments WHERE workspace_id = ? AND tag_id = ?${input.entityType ? ' AND entity_type = ?' : ''}`,
            ...([s.ws, t.id, ...(input.entityType ? [input.entityType] : [])] as SqlValue[]),
          )
          const all = rows
            .flatMap((r) => {
              const title = ENTITIES[r.entity_type].title(s, r.entity_id)
              return title === undefined ? [] : [{ entityType: r.entity_type, entityId: r.entity_id, title }]
            })
            .sort((a, b) => a.entityType.localeCompare(b.entityType) || a.title.localeCompare(b.title) || a.entityId.localeCompare(b.entityId))
          const items = all.slice(input.offset, input.offset + input.limit)
          const next = input.offset + items.length
          return { items, total: all.length, limit: input.limit, offset: input.offset, nextOffset: next < all.length ? next : null }
        }),
    }),
    defineAction({
      id: 'M08.A09',
      moduleId: MOD,
      name: 'Merge tags',
      description: 'Moves every assignment of the source tag to the target tag, drops duplicates and deletes the source. Use when: two labels mean the same thing. Returns: moved and dropped counts.',
      input: z.object({ sourceId: idSchema, targetId: idSchema }).strict(),
      output: z.object({ targetId: z.string(), moved: z.number().int(), duplicatesDropped: z.number().int() }).strict(),
      effects: ['destructive'],
      execute: (input, ctx) =>
        write(ctx, (s) => {
          if (input.sourceId === input.targetId) fail('invalid_input', 'Source and target tag must differ')
          const src = getTag(s, input.sourceId)
          const dst = getTag(s, input.targetId)
          const moved = s.db.run('UPDATE OR IGNORE tag_assignments SET tag_id = ? WHERE workspace_id = ? AND tag_id = ?', dst.id, s.ws, src.id).changes
          const duplicatesDropped = s.db.run('DELETE FROM tag_assignments WHERE workspace_id = ? AND tag_id = ?', s.ws, src.id).changes
          s.db.run('DELETE FROM tags WHERE workspace_id = ? AND id = ?', s.ws, src.id)
          return { targetId: dst.id, moved, duplicatesDropped }
        }),
    }),
    defineAction({
      id: 'M08.A10',
      moduleId: MOD,
      name: 'View tag usage counts',
      description: 'Counts assignments per record type for one tag or for all tags. Use when: checking how used a tag is, finding unused tags. Returns: a page of tags with total and per-type counts.',
      input: z.object({ tagId: idSchema.optional(), ...pageInput }).strict(),
      output: pageOutput(
        z.object({ tagId: z.string(), name: z.string(), total: z.number().int(), byType: z.record(z.string(), z.number().int()) }).strict(),
      ),
      effects: ['read'],
      execute: (input, ctx) =>
        read(ctx, (s) => {
          if (input.tagId) getTag(s, input.tagId)
          const page = paginate(
            s,
            {
              select: 'id, name',
              from: 'tags',
              where: input.tagId ? 'workspace_id = ? AND id = ?' : 'workspace_id = ?',
              params: input.tagId ? [s.ws, input.tagId] : [s.ws],
              order: 'name_key, id',
              map: (r) => ({ tagId: r.id as string, name: r.name as string, total: 0, byType: {} as Record<string, number> }),
            },
            input,
          )
          if (page.items.length === 0) return page
          const counts = s.db.all<{ tag_id: string; entity_type: string; n: number }>(
            `SELECT tag_id, entity_type, COUNT(*) AS n FROM tag_assignments WHERE workspace_id = ? AND tag_id IN (${page.items.map(() => '?').join(',')}) GROUP BY tag_id, entity_type`,
            s.ws,
            ...page.items.map((i) => i.tagId),
          )
          for (const c of counts) {
            const item = page.items.find((i) => i.tagId === c.tag_id)
            if (item) {
              item.byType[c.entity_type] = c.n
              item.total += c.n
            }
          }
          return page
        }),
    }),
  ],
})

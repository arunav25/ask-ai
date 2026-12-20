import type { EntityType } from '../../domain/types.js'
import type { Scope } from './scope.js'

/** Tables whose rows carry a unique key that includes the entity, so a repoint can collide with the target's rows. */
const UNIQUE_POLYMORPHIC = ['note_links', 'tag_assignments', 'custom_field_values'] as const

/**
 * Moves every polymorphic reference (notes, tags, custom values, activity) from one record to another.
 * Where the target already has the same link, the target's row wins and the source's row is dropped.
 * Returns the number of rows moved per table.
 */
export function repointPolymorphic(s: Scope, type: EntityType, fromId: string, toId: string): Record<string, number> {
  const moved: Record<string, number> = {}
  for (const t of UNIQUE_POLYMORPHIC) {
    moved[t] = s.db.run(`UPDATE OR IGNORE ${t} SET entity_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`, toId, s.ws, type, fromId).changes
    s.db.run(`DELETE FROM ${t} WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`, s.ws, type, fromId)
  }
  moved.activity_events = s.db.run('UPDATE activity_events SET entity_id = ? WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?', toId, s.ws, type, fromId).changes
  return moved
}

/** Repoints a plain foreign-key column. `table` and `column` are fixed in code. */
export function repointColumn(s: Scope, table: string, column: string, fromId: string, toId: string): number {
  return s.db.run(`UPDATE ${table} SET ${column} = ? WHERE workspace_id = ? AND ${column} = ?`, toId, s.ws, fromId).changes
}

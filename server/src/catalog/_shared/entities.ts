import type { EntityType } from '../../domain/types.js'
import { fail } from './errors.js'
import type { Scope } from './scope.js'

export type { EntityType }
export { ENTITY_TYPES } from '../../domain/types.js'

interface EntityDef {
  table: string
  label: string
  /** Display title of the record, or undefined when it does not exist in the workspace. */
  title(s: Scope, id: string): string | undefined
}

/** The one list of record types that notes, tags, custom fields and activity can point at. */
export const ENTITIES: Record<EntityType, EntityDef> = {
  contact: { table: 'contacts', label: 'Contact', title: (s, id) => {
    const c = s.repos.contacts.get(id)
    return c && `${c.firstName} ${c.lastName}`
  } },
  company: { table: 'companies', label: 'Company', title: (s, id) => s.repos.companies.get(id)?.name },
  lead: { table: 'leads', label: 'Lead', title: (s, id) => {
    const l = s.repos.leads.get(id)
    const c = l && s.repos.contacts.get(l.contactId)
    return l && `Lead: ${c ? `${c.firstName} ${c.lastName}` : l.id}`
  } },
  opportunity: { table: 'opportunities', label: 'Opportunity', title: (s, id) => s.repos.opportunities.get(id)?.name },
  task: { table: 'tasks', label: 'Task', title: (s, id) => s.repos.tasks.get(id)?.title },
  note: { table: 'notes', label: 'Note', title: (s, id) => {
    const n = s.repos.notes.get(id)
    return n && (n.title ?? n.body.slice(0, 60))
  } },
}

/** Throws invalid_reference when the record does not exist in the caller's workspace. */
export function mustExist(s: Scope, type: EntityType, id: string): string {
  const title = ENTITIES[type].title(s, id)
  if (title === undefined) fail('invalid_reference', `${ENTITIES[type].label} does not exist (id: ${id})`)
  return title
}

import type { EntityType } from '../../domain/types.js'
import type { Scope } from './scope.js'

/** Records a timeline event. Summaries are short fixed templates: ids and counts, never free text or PII. */
export function logActivity(
  s: Scope,
  e: { kind: string; entityType: EntityType; entityId: string; contactId?: string | null; summary: string },
): void {
  s.repos.activityEvents.insert({
    id: s.newId('act'),
    entityType: e.entityType,
    entityId: e.entityId,
    contactId: e.contactId ?? null,
    kind: e.kind,
    summary: e.summary.slice(0, 200),
    actorId: s.ctx.actor.id,
    occurredAt: s.now(),
  })
}

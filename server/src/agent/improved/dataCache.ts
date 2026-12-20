import type { Registry } from '../../registry/registry.js'
import type { Clock } from '../../runtime.js'
import { canonicalJson } from '../../storage/stateHash.js'

export interface ReadCacheKeyParts {
  workspaceId: string
  actorId: string
  actorRole: string
  actionId: string
  args: unknown
}
export interface PopulateToken {
  key: string
  workspaceId: string
  version: number
}
export type Lookup = { hit: true; output: unknown } | { hit: false; token: PopulateToken | undefined }
export interface ReadCacheStats {
  hits: number
  misses: number
  invalidations: number
  evictions: number
  populateRejected: number
  size: number
}
export interface ReadCache {
  /** Only read-only actions are cached. */
  eligible(actionId: string): boolean
  lookup(k: ReadCacheKeyParts): Lookup
  /** False when a write ran between the lookup and now, so the result may be stale. */
  populate(token: PopulateToken, output: unknown): boolean
  /** Call before any step that may change records. Reads that started earlier cannot populate. */
  beginWrite(workspaceId: string): void
  /** Call after that step, whatever its result. Clears the workspace. */
  endWrite(workspaceId: string): void
  invalidateWorkspace(workspaceId: string): void
  stats(): ReadCacheStats
}

interface Slot {
  workspaceId: string
  output: string
  expires: number
}

/**
 * Read results, per workspace, per actor and role. A write in a workspace clears that workspace.
 * A read that was in flight during a write is not stored. Entries expire on the injected clock
 * and the oldest are evicted at capacity. Outputs are stored as JSON, so a hit is a fresh copy.
 */
export function createReadCache(deps: { clock: Clock; registry: Registry; ttlMs: number; maxEntries: number }): ReadCache {
  const slots = new Map<string, Slot>()
  const versions = new Map<string, number>()
  const inFlight = new Map<string, number>()
  const st = { hits: 0, misses: 0, invalidations: 0, evictions: 0, populateRejected: 0 }
  const version = (w: string) => versions.get(w) ?? 0
  const bump = (w: string) => versions.set(w, version(w) + 1)
  const flush = (w: string) => {
    for (const [k, v] of slots) if (v.workspaceId === w) slots.delete(k)
    st.invalidations++
  }
  return {
    eligible(actionId) {
      const e = deps.registry.get(actionId)
      return !!e && e.summary.effects.length > 0 && e.summary.effects.every((x) => x === 'read')
    },
    lookup(k) {
      if (deps.ttlMs <= 0) return { hit: false, token: undefined }
      const key = `${k.workspaceId}|${k.actorId}|${k.actorRole}|${k.actionId}|${canonicalJson(k.args)}`
      const slot = slots.get(key)
      if (slot && slot.expires > deps.clock.now().getTime()) {
        // Refresh recency.
        slots.delete(key)
        slots.set(key, slot)
        st.hits++
        return { hit: true, output: JSON.parse(slot.output) }
      }
      if (slot) slots.delete(key)
      st.misses++
      return { hit: false, token: { key, workspaceId: k.workspaceId, version: version(k.workspaceId) } }
    },
    populate(token, output) {
      if (token.version !== version(token.workspaceId) || inFlight.get(token.workspaceId)) {
        st.populateRejected++
        return false
      }
      const json = JSON.stringify(output)
      if (json === undefined) return false
      slots.set(token.key, { workspaceId: token.workspaceId, output: json, expires: deps.clock.now().getTime() + deps.ttlMs })
      while (slots.size > deps.maxEntries) {
        slots.delete(slots.keys().next().value as string)
        st.evictions++
      }
      return true
    },
    beginWrite(w) {
      inFlight.set(w, (inFlight.get(w) ?? 0) + 1)
      bump(w)
    },
    endWrite(w) {
      inFlight.set(w, Math.max(0, (inFlight.get(w) ?? 1) - 1))
      bump(w)
      flush(w)
    },
    invalidateWorkspace(w) {
      bump(w)
      flush(w)
    },
    stats: () => ({ ...st, size: slots.size }),
  }
}

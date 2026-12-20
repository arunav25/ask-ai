import type { ContextRetrieval } from './contextRetriever.js'

export interface Tiering {
  /** Full schema in the prompt. */
  full: string[]
  /** One line each: id, name, effects, required args. */
  stub: string[]
}

/**
 * Top k by rank, plus every pinned action, get a full schema. The rest are stubs. Order is kept.
 * A derived step is written with the full schemas of the actions it reads from: when all of `needs` are candidates, they all get one.
 */
export function assignTiers(r: ContextRetrieval, k: number, pinned: ReadonlySet<string>, needs: readonly string[] = []): Tiering {
  const ids = new Set(r.candidates.map((c) => c.actionId))
  const lift = needs.length > 0 && needs.every((id) => ids.has(id))
  const full: string[] = []
  const stub: string[] = []
  for (const c of r.candidates) {
    if (full.length < k || pinned.has(c.actionId) || (lift && needs.includes(c.actionId))) full.push(c.actionId)
    else stub.push(c.actionId)
  }
  return { full, stub }
}

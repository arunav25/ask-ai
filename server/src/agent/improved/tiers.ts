import type { ContextRetrieval } from './contextRetriever.js'

export interface Tiering {
  /** Full schema in the prompt. */
  full: string[]
  /** One line each: id, name, effects, required args. */
  stub: string[]
}

/** Top k by rank, plus every pinned action, get a full schema. The rest are stubs. Order is kept. */
export function assignTiers(r: ContextRetrieval, k: number, pinned: ReadonlySet<string>): Tiering {
  const full: string[] = []
  const stub: string[] = []
  for (const c of r.candidates) {
    if (full.length < k || pinned.has(c.actionId)) full.push(c.actionId)
    else stub.push(c.actionId)
  }
  return { full, stub }
}

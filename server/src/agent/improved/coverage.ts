import { tokenize } from '../retrieval.js'
import type { Catalog } from './catalogCache.js'
import type { ContextRetrieval } from './contextRetriever.js'
import type { Tuning } from './flags.js'

export type RetrievalOutcome = 'ok' | 'widened' | 'miss' | 'unsupported'
export interface WidenTrigger {
  kind: 'low_top' | 'missing_module' | 'cross_module_tie' | 'unlisted_action' | 'stub_used'
  detail: string[]
}

/** Why the shortlist may not cover the request. Empty means confident. Pure. */
export function uncertainty(r: ContextRetrieval, tuning: Tuning): WidenTrigger[] {
  const out: WidenTrigger[] = []
  const s = r.signals
  if (s.topScore < tuning.lowTopScore) out.push({ kind: 'low_top', detail: [String(s.topScore)] })
  if (s.missingModules.length) out.push({ kind: 'missing_module', detail: [...s.missingModules] })
  if (s.tie) out.push({ kind: 'cross_module_tie', detail: [] })
  return out
}

/**
 * Nothing was retrieved. Decide from the catalog's own vocabulary, with no keyword list:
 * - 'defer': no content words, or too little evidence. The planner decides (it may answer or ask).
 * - 'miss': the request uses words the catalog knows and names a module noun. Ranking failed.
 * - 'unsupported': at least two content words and none of them is in the catalog.
 * Only actions the actor may run count, so a denied module never shows up as a miss.
 */
export function classifyNoMatch(query: string, allowed: ReadonlySet<string>, catalog: Catalog, tuning: Tuning): 'defer' | 'miss' | 'unsupported' {
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return 'defer'
  const allowedModules = new Set<string>()
  for (const id of allowed) {
    const e = catalog.entries.get(id)
    if (e) allowedModules.add(e.moduleId)
  }
  const known = terms.filter((t) => catalog.vocabulary.has(t)).length
  const nouns = terms.filter((t) => (catalog.nounToModules.get(t) ?? []).some((m) => allowedModules.has(m))).length
  if (nouns >= 1 && known / terms.length >= tuning.missCoverage) return 'miss'
  return known === 0 && terms.length >= 2 ? 'unsupported' : 'defer'
}

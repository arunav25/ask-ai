import type { Registry } from '../../registry/registry.js'
import { moduleOfAction } from '../../registry/ids.js'
import { type Candidate, type Retrieval, createLexicalRetriever, stem, tokenize } from '../retrieval.js'
import type { ConversationContext } from '../types.js'
import type { Catalog } from './catalogCache.js'
import type { Tuning } from './flags.js'
import { type Verb, VERBS } from './verbs.js'

/** Constants for the boosts. Exported so tests can reason about them. */
export const BOOSTS = { context: 1.6, noun: 1.5, verb: 1.2, pending: 1.5 } as const

export interface RetrieveOpts {
  budget: number
  pin?: readonly string[]
  ctx?: ConversationContext
  /** 0 is the first pass. Each round adds `widenExtra` candidates. */
  round?: number
  catalog: Catalog
  /** false: keep the plain BM25 order (no boosts, no module diversity). Signals are still computed. */
  boost?: boolean
}
export interface ContextCandidate extends Candidate {
  moduleId: string
  reasons: string[]
}
export interface ContextRetrieval extends Retrieval {
  candidates: ContextCandidate[]
  signals: { topScore: number; secondScore: number; queryModules: string[]; missingModules: string[]; tie: boolean }
}
export interface ContextRetriever {
  retrieve(query: string, o: RetrieveOpts): ContextRetrieval
}

const LARGE = 10_000

function verbClass(terms: readonly string[]): Verb | undefined {
  for (const t of terms) if (VERBS[t]) return VERBS[t]
  return undefined
}

/**
 * Ranks with the baseline BM25 scores, then applies deterministic boosts from the conversation
 * context, the module nouns in the query and the verb class. Keeps the best actions of each module
 * the request names, so one noisy module cannot fill the list.
 */
export function createContextRetriever(registry: Registry, tuning: Tuning): ContextRetriever {
  const base = createLexicalRetriever(registry)
  return {
    retrieve(query, { budget, pin = [], ctx, round = 0, catalog, boost = true }) {
      const lex = base.retrieve(query, { budget: LARGE })
      const terms = [...new Set(tokenize(query))]
      const queryModules = [...new Set(terms.flatMap((t) => catalog.nounToModules.get(t) ?? []))].sort()
      const ctxModules = new Set<string>()
      if (ctx) {
        for (const k of Object.keys(ctx.selected)) ctxModules.add(k)
        for (const k of Object.keys(ctx.lastOutputs)) ctxModules.add(moduleOfAction(k))
        for (const id of ctx.pending?.candidateActionIds ?? []) ctxModules.add(moduleOfAction(id))
      }
      const verb = verbClass(terms)
      const plural = (() => {
        const raw = query.toLowerCase().split(/[^a-z]+/)
        return raw.some((w) => w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && catalog.nounToModules.has(stem(w)))
      })()

      const scored: ContextCandidate[] = lex.candidates.map((c) => {
        const e = catalog.entries.get(c.actionId)
        const reasons = ['bm25']
        let score = c.score
        if (e && boost) {
          if (queryModules.includes(e.moduleId)) {
            score *= BOOSTS.noun
            reasons.push(`noun:${e.moduleId}`)
          } else if (ctxModules.has(e.moduleId)) {
            score *= BOOSTS.context
            reasons.push(`ctx:${e.moduleId}`)
          }
          if (verb) {
            const readOnly = e.effects.length === 1 && e.effects[0] === 'read'
            const isDraft = /draft/i.test(e.name)
            const ok =
              verb === 'read' ? readOnly : verb === 'write' ? e.effects.includes('write') || e.effects.includes('destructive') : verb === 'send' ? e.effects.includes('external') && !isDraft : isDraft
            if (ok) {
              score *= BOOSTS.verb
              reasons.push(`verb:${verb}`)
            }
          }
          // A plural noun asks for a list or search, a singular one for one record.
          if (plural && queryModules.includes(e.moduleId) && /\b(list|search)\b/i.test(e.name)) {
            score *= 1.1
            reasons.push('plural')
          }
        }
        return { actionId: c.actionId, score: Math.round(score * 1000) / 1000, matched: c.matched, moduleId: e?.moduleId ?? moduleOfAction(c.actionId), reasons }
      })
      scored.sort((a, b) => b.score - a.score || (a.actionId < b.actionId ? -1 : 1))

      const total = Math.min(LARGE, budget + tuning.widenExtra * round)
      const pinned: ContextCandidate[] = pin
        .filter((id) => registry.has(id))
        .map((id) => scored.find((c) => c.actionId === id) ?? { actionId: id, score: 0, matched: ['pinned'], moduleId: moduleOfAction(id), reasons: ['pin'] })
      const chosen = new Map<string, ContextCandidate>(pinned.map((p) => [p.actionId, p]))
      const take = (c: ContextCandidate | undefined) => {
        if (c && chosen.size < total && !chosen.has(c.actionId)) chosen.set(c.actionId, c)
      }
      for (const c of scored.slice(0, boost ? Math.ceil(total / 2) : total)) take(c)
      // Round robin over the modules the request names, then the modules of the conversation.
      const wanted = [...queryModules, ...[...ctxModules].filter((m) => !queryModules.includes(m))]
      for (let depth = 0; boost && chosen.size < total && depth < total; depth++) {
        let added = false
        for (const m of wanted) {
          const mine = scored.filter((c) => c.moduleId === m && !chosen.has(c.actionId))
          if (mine[0] && chosen.size < total) {
            take(mine[0])
            added = true
          }
        }
        if (!added) break
      }
      for (const c of scored) take(c)

      // A module named in the query with no candidate yet: when widening, add its first read action.
      if (round > 0) {
        for (const m of queryModules) {
          if ([...chosen.values()].some((c) => c.moduleId === m)) continue
          const id = (catalog.moduleActions.get(m) ?? []).find((a) => catalog.entries.get(a)?.effects.every((x) => x === 'read'))
          if (id) chosen.set(id, { actionId: id, score: 0, matched: ['widen'], moduleId: m, reasons: ['widen:module'] })
        }
      }

      // An action may name a lookup for one of its id arguments. Keep that lookup when the query mentions the argument.
      // The lookups replace the lowest ranked unpinned entries, so the budget stays fixed.
      const termSet = new Set(terms)
      const lookups: string[] = []
      for (const c of chosen.values()) {
        for (const [arg, lookup] of Object.entries(registry.get(c.actionId)?.action.resolvers ?? {})) {
          const words = tokenize(arg.replace(/Id$/, ''))
          if (words.length && words.every((w) => termSet.has(w)) && !chosen.has(lookup) && !lookups.includes(lookup) && registry.has(lookup)) lookups.push(lookup)
        }
      }
      if (lookups.length) {
        const keep = [...chosen.values()].slice(0, Math.max(pinned.length, total - lookups.length))
        chosen.clear()
        for (const c of keep) chosen.set(c.actionId, c)
        for (const id of lookups) chosen.set(id, { actionId: id, score: scored.find((c) => c.actionId === id)?.score ?? 0, matched: ['resolver'], moduleId: moduleOfAction(id), reasons: ['resolver'] })
      }
      const candidates = [...chosen.values()].slice(0, Math.max(total, pinned.length) + (round > 0 ? queryModules.length : 0))
      const above = scored.filter((c) => c.score > 0)
      const top = above[0]
      const second = above.find((c) => c.moduleId !== top?.moduleId)
      const present = new Set(candidates.map((c) => c.moduleId))
      return {
        candidates,
        noMatch: lex.noMatch && pinned.length === 0,
        indexVersion: registry.version,
        signals: {
          topScore: top?.score ?? 0,
          secondScore: second?.score ?? 0,
          queryModules,
          missingModules: queryModules.filter((m) => !present.has(m)),
          tie: !!top && !!second && top.score - second.score < tuning.tieMargin * top.score,
        },
      }
    },
  }
}

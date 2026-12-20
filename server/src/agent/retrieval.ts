import type { Registry } from '../registry/registry.js'

export interface Candidate {
  actionId: string
  score: number
  matched: string[]
}
export interface Retrieval {
  candidates: Candidate[]
  /** True when nothing scores above the floor. The planner must not plan steps then. */
  noMatch: boolean
  indexVersion: string
}
export interface Retriever {
  retrieve(query: string, opts: { budget: number; pin?: readonly string[] }): Retrieval
}

/** Below this score a match is noise. Tuned in retrieval.spec.ts. */
export const MIN_SCORE = 1.5

const STOP = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'at', 'is', 'are', 'it', 'its', 'with', 'by', 'from', 'as', 'be',
  'this', 'that', 'please', 'how', 'what', 'who', 'which', 'why', 'hello', 'hi', 'hey', 'there', 'here', 'good', 'morning', 'thanks', 'thank', 'can', 'you', 'me', 'my', 'i', 'we', 'named', 'called', 'use', 'when', 'returns', 'new', 'one', 'any', 'all',
])

/** Light suffix stripping. Enough to match "creating" with "create" and "contacts" with "contact". */
export function stem(w: string): string {
  let s = w
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`
  else if (s.length > 4 && s.endsWith('ing')) s = s.slice(0, -3)
  else if (s.length > 3 && s.endsWith('ed')) s = s.slice(0, -2)
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1)
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1)
  return s
}

/** Plain-word variants of the same verb. Applied to the index and to the query alike. */
const SYNONYMS: Record<string, string> = Object.fromEntries(
  Object.entries({ make: 'create', add: 'create', register: 'create', lookup: 'search', find: 'search', look: 'search' }).map(([k, v]) => [stem(k), stem(v)]),
)

/** Lowercase words, camelCase split, stop words dropped, stemmed. */
export function tokenize(text: string): string[] {
  return text
    // Emails, urls and ids carry values, not intent.
    .replace(/\S+@\S+|https?:\/\/\S+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w) && !/\d/.test(w))
    .map(stem)
    .map((w) => SYNONYMS[w] ?? w)
}

function editsOne(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    // substitution or adjacent swap
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a]
  return long.slice(i + 1) === short.slice(i)
}

interface Doc {
  actionId: string
  tf: Map<string, number>
  len: number
}

const K1 = 1.2
const B = 0.3
const NAME_WEIGHT = 3
const FIELD_WEIGHT = 2

/** BM25 over action names, descriptions and input field names. Rebuilt when the registry version changes. */
export function createLexicalRetriever(registry: Registry): Retriever {
  let builtFor = ''
  let docs: Doc[] = []
  let df = new Map<string, number>()
  let avgLen = 1

  function build(): void {
    docs = registry.list().map((s) => {
      const d = registry.get(s.id)?.description
      const props = Object.keys((d?.inputSchema.properties as Record<string, unknown> | undefined) ?? {})
      const tf = new Map<string, number>()
      const add = (tokens: string[], w: number) => {
        for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + w)
      }
      add(tokenize(s.name), NAME_WEIGHT)
      add(tokenize(s.description), 1)
      add(props.flatMap(tokenize), FIELD_WEIGHT)
      let len = 0
      for (const n of tf.values()) len += n
      return { actionId: s.id, tf, len }
    })
    df = new Map()
    for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1)
    avgLen = docs.reduce((n, d) => n + d.len, 0) / Math.max(1, docs.length)
    builtFor = registry.version
  }

  const correct = (t: string): string => {
    if (df.has(t) || t.length < 5) return t
    for (const v of df.keys()) if (v[0] === t[0] && editsOne(t, v)) return v
    return t
  }

  return {
    retrieve(query, { budget, pin = [] }) {
      if (builtFor !== registry.version) build()
      const terms = [...new Set(tokenize(query).map(correct))]
      const n = docs.length
      const scored: Candidate[] = []
      for (const d of docs) {
        let score = 0
        const matched: string[] = []
        for (const t of terms) {
          const f = d.tf.get(t)
          if (!f) continue
          const idf = Math.log(1 + (n - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5))
          score += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / avgLen))
          matched.push(t)
        }
        if (score > 0) scored.push({ actionId: d.actionId, score: Math.round(score * 1000) / 1000, matched })
      }
      scored.sort((a, b) => b.score - a.score || (a.actionId < b.actionId ? -1 : 1))
      const noMatch = !scored.some((c) => c.score >= MIN_SCORE)
      const above = scored.filter((c) => c.score >= MIN_SCORE)
      const pinned = pin.filter((id) => registry.has(id)).map((id) => above.find((c) => c.actionId === id) ?? { actionId: id, score: 0, matched: ['pinned'] })
      const rest = above.filter((c) => !pinned.some((p) => p.actionId === c.actionId))
      const ranked = [...pinned, ...rest].slice(0, budget)
      // An action may name a lookup for one of its id arguments. Keep that lookup when the query mentions the argument.
      const termSet = new Set(terms)
      const wanted: string[] = []
      for (const c of ranked) {
        for (const [arg, lookup] of Object.entries(registry.get(c.actionId)?.action.resolvers ?? {})) {
          const words = tokenize(arg.replace(/Id$/, ''))
          if (words.length && words.every((w) => termSet.has(w)) && !ranked.some((r) => r.actionId === lookup) && !wanted.includes(lookup)) wanted.push(lookup)
        }
      }
      const extra: Candidate[] = wanted.filter((id) => registry.has(id)).map((id) => ({ actionId: id, score: scored.find((c) => c.actionId === id)?.score ?? 0, matched: ['resolver'] }))
      // Keep the budget fixed: the lookups replace the lowest ranked unpinned entries.
      const keep = ranked.slice(0, Math.max(pinned.length, budget - extra.length))
      const candidates = [...keep, ...extra].slice(0, budget)
      return { candidates, noMatch: noMatch && pinned.length === 0, indexVersion: registry.version }
    },
  }
}

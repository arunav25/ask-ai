import type { Registry } from '../../registry/registry.js'
import { renderAction } from '../schemaRender.js'
import { stem, tokenize } from '../retrieval.js'
import { VERBS } from './verbs.js'

export interface CatalogEntry {
  id: string
  moduleId: string
  name: string
  effects: readonly string[]
  /** Effects are exactly `read`. */
  readOnly: boolean
  /** Required argument names, as the stub lists them. */
  required: readonly string[]
  fullText: string
  stubText: string
  fullBytes: number
  stubBytes: number
}
export interface Catalog {
  version: string
  entries: ReadonlyMap<string, CatalogEntry>
  /** Stemmed noun of a module name to the modules it names. "contacts" and "contact" are one noun. */
  nounToModules: ReadonlyMap<string, readonly string[]>
  /** Every stemmed word used by an action name, description or input field. */
  vocabulary: ReadonlySet<string>
  /** Action ids per module, in id order. */
  moduleActions: ReadonlyMap<string, readonly string[]>
}
export interface CatalogCache {
  /** `reuse: false` rebuilds every time. Same result, no reuse. */
  get(registry: Registry, reuse?: boolean): Catalog
  stats(): { hits: number; misses: number; rebuilds: number; version: string }
}

/** One line: id, name, effects and the required argument names. */
export function renderStub(id: string, name: string, effects: readonly string[], required: readonly string[]): string {
  return `${id} ${name} [${effects.join(',')}] req:${required.join(',') || '-'}`
}

function build(registry: Registry): Catalog {
  const entries = new Map<string, CatalogEntry>()
  const vocabulary = new Set<string>()
  const moduleActions = new Map<string, string[]>()
  for (const s of registry.list()) {
    const d = registry.get(s.id)?.description
    if (!d) continue
    const required = ((d.inputSchema.required ?? []) as string[]).slice()
    const props = Object.keys((d.inputSchema.properties as Record<string, unknown> | undefined) ?? {})
    const fullText = renderAction(d)
    const stubText = renderStub(d.id, d.name, d.effects, required)
    entries.set(s.id, { id: s.id, moduleId: s.moduleId, name: s.name, effects: s.effects, readOnly: s.effects.length === 1 && s.effects[0] === 'read', required, fullText, stubText, fullBytes: Buffer.byteLength(fullText), stubBytes: Buffer.byteLength(stubText) })
    for (const t of [...tokenize(s.name), ...tokenize(s.description), ...props.flatMap(tokenize)]) vocabulary.add(t)
    const list = moduleActions.get(s.moduleId) ?? []
    list.push(s.id)
    moduleActions.set(s.moduleId, list)
  }
  const nouns = new Map<string, string[]>()
  for (const m of registry.modules()) {
    const words = tokenize(m.name)
    for (const t of words) {
      // In a multi-word name a verb is not a noun: "Smart Lists" names smart lists, not the verb list.
      if (words.length > 1 && VERBS[stem(t)]) continue
      const list = nouns.get(stem(t)) ?? []
      if (!list.includes(m.id)) list.push(m.id)
      nouns.set(stem(t), list)
    }
  }
  return { version: registry.version, entries, nounToModules: nouns, vocabulary, moduleActions }
}

/**
 * Catalog metadata does not depend on a workspace, so one process-wide copy is fine.
 * It holds no records.
 */
export function createCatalogCache(): CatalogCache {
  let cached: Catalog | undefined
  const st = { hits: 0, misses: 0, rebuilds: 0, version: '' }
  return {
    get(registry, reuse = true) {
      if (reuse && cached && cached.version === registry.version) {
        st.hits++
        return cached
      }
      st.misses++
      st.rebuilds++
      cached = build(registry)
      st.version = cached.version
      return cached
    },
    stats: () => ({ ...st }),
  }
}

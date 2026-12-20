const KEY = 'askai.conversationId'
const HASH = /^#c=([A-Za-z0-9_-]{1,64})$/

export interface ConversationIdStore {
  get(): string | null
  set(id: string): void
  clear(): void
}

/** The active conversation lives in the URL hash, so a reload and a shared tab keep it. localStorage is the fallback. */
export const localConversationStore: ConversationIdStore = {
  get() {
    const m = HASH.exec(location.hash)
    if (m) return m[1] as string
    try {
      return localStorage.getItem(KEY)
    } catch {
      return null
    }
  },
  set(id) {
    history.replaceState(null, '', `#c=${id}`)
    try {
      localStorage.setItem(KEY, id)
    } catch {
      // Storage may be blocked. The hash still keeps the id for this tab.
    }
  },
  clear() {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
    try {
      localStorage.removeItem(KEY)
    } catch {
      // ignore
    }
  },
}

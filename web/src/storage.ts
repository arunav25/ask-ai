const KEY = 'askai.conversationId'

export interface ConversationIdStore {
  get(): string | null
  set(id: string): void
  clear(): void
}

export const localConversationStore: ConversationIdStore = {
  get() {
    try {
      return localStorage.getItem(KEY)
    } catch {
      return null
    }
  },
  set(id) {
    try {
      localStorage.setItem(KEY, id)
    } catch {
      // Storage may be blocked. The chat still works for this page view.
    }
  },
  clear() {
    try {
      localStorage.removeItem(KEY)
    } catch {
      // ignore
    }
  },
}

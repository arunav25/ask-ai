import { ref } from 'vue'
import * as defaultApi from '../api/client'
import { ApiError, type ChatMessage, type Run } from '../api/client'
import { type ConversationIdStore, localConversationStore } from '../storage'

export type ChatApi = Pick<typeof defaultApi, 'sendChat' | 'getConversation'>

export function useChat(api: ChatApi = defaultApi, store: ConversationIdStore = localConversationStore) {
  const messages = ref<ChatMessage[]>([])
  /** Runs of this page session, keyed by assistant message id. History after a reload shows text only. */
  const runs = ref<Record<string, Run>>({})
  const status = ref<'idle' | 'loading' | 'error'>('idle')
  const error = ref<{ code: string; message: string } | null>(null)
  let conversationId = store.get() ?? undefined
  let lastText = ''

  async function load(): Promise<void> {
    if (!conversationId) return
    try {
      messages.value = (await api.getConversation(conversationId)).messages
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        store.clear()
        conversationId = undefined
      } else {
        fail(e)
      }
    }
  }

  function fail(e: unknown): void {
    status.value = 'error'
    error.value =
      e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'unknown', message: 'Something went wrong.' }
  }

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (!message || status.value === 'loading') return
    lastText = message
    status.value = 'loading'
    error.value = null
    try {
      const res = await api.sendChat({ message, conversationId })
      conversationId = res.conversationId
      store.set(res.conversationId)
      messages.value = [...messages.value, res.userMessage, res.assistantMessage]
      if (res.run) runs.value = { ...runs.value, [res.assistantMessage.id]: res.run }
      status.value = 'idle'
    } catch (e) {
      // The server stores the user message even when the model fails. Show it, so a retry is visible.
      if (e instanceof ApiError && e.details?.conversationId) {
        conversationId = e.details.conversationId
        store.set(conversationId)
        await load()
      }
      fail(e)
    }
  }

  const retry = (): Promise<void> => send(lastText)

  return { messages, runs, status, error, load, send, retry }
}

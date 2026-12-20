import { ref } from 'vue'
import * as defaultApi from '../api/client'
import { ApiError, type ChatMessage, type Run } from '../api/client'
import { type ConversationIdStore, localConversationStore } from '../storage'

export type ChatApi = Pick<typeof defaultApi, 'sendChat' | 'getConversation'> &
  Partial<Pick<typeof defaultApi, 'approveConfirmation' | 'declineConfirmation' | 'getPendingConfirmation'>>

export interface Decision {
  state: 'working' | 'approved' | 'declined' | 'stale' | 'error'
  message?: string
}

export function useChat(api: ChatApi = defaultApi, store: ConversationIdStore = localConversationStore) {
  const messages = ref<ChatMessage[]>([])
  /** Runs of this page session, keyed by assistant message id. History after a reload shows text only. */
  const runs = ref<Record<string, Run>>({})
  const status = ref<'idle' | 'loading' | 'error'>('idle')
  const error = ref<{ code: string; message: string } | null>(null)
  /** What happened to each confirmation card, by confirmation id. The token never leaves this memory. */
  const decisions = ref<Record<string, Decision>>({})
  let conversationId = store.get() ?? undefined
  let lastText = ''

  async function load(): Promise<void> {
    if (!conversationId) return
    try {
      messages.value = (await api.getConversation(conversationId)).messages
      await restorePending()
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        store.clear()
        conversationId = undefined
      } else {
        fail(e)
      }
    }
  }

  /** After a reload the card comes back from the server, with a new token. */
  async function restorePending(): Promise<void> {
    if (!conversationId || !api.getPendingConfirmation) return
    try {
      const confirmation = await api.getPendingConfirmation(conversationId)
      const last = [...messages.value].reverse().find((m) => m.role === 'assistant')
      if (!confirmation || !last) return
      runs.value = {
        ...runs.value,
        [last.id]: { status: 'awaiting_confirmation', steps: [], counts: { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0 }, traceId: '', confirmation },
      }
      decisions.value = Object.fromEntries(Object.entries(decisions.value).filter(([id]) => id !== confirmation.id))
    } catch {
      // The card is optional on reload. The conversation still works.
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

  /** Approve or decline. One decision at a time per card, so a double click sends one request. */
  async function decide(messageId: string, action: 'approve' | 'decline'): Promise<void> {
    const c = runs.value[messageId]?.confirmation
    const call = action === 'approve' ? api.approveConfirmation : api.declineConfirmation
    if (!c?.token || !conversationId || !call || decisions.value[c.id]?.state === 'working') return
    const set = (d: Decision): void => {
      decisions.value = { ...decisions.value, [c.id]: d }
    }
    set({ state: 'working' })
    try {
      const res = await call({ id: c.id, token: c.token, conversationId })
      messages.value = [...messages.value, res.assistantMessage]
      runs.value = { ...runs.value, [res.assistantMessage.id]: res.run }
      set({ state: action === 'approve' ? 'approved' : 'declined' })
    } catch (e) {
      if (!(e instanceof ApiError)) {
        set({ state: 'error', message: 'Something went wrong. Nothing was confirmed. Try again.' })
        return
      }
      const fresh = (e.details as { confirmation?: defaultApi.Confirmation } | undefined)?.confirmation
      if (e.code === 'scope_changed' && fresh) {
        runs.value = { ...runs.value, [messageId]: { ...runs.value[messageId]!, confirmation: fresh } }
        set({ state: 'error', message: `${e.message} The preview below is updated.` })
        return
      }
      const dead = ['stale_confirmation', 'confirmation_expired', 'confirmation_decided', 'confirmation_forbidden', 'confirmation_not_found']
      set(dead.includes(e.code) ? { state: 'stale', message: e.message } : { state: 'error', message: `${e.message} Nothing was confirmed. Try again.` })
    }
  }

  /** Asks the server for the current pending confirmation after a stale or failed decision. */
  async function refresh(): Promise<void> {
    await restorePending()
  }

  return { messages, runs, status, error, decisions, load, send, retry, decide, refresh }
}

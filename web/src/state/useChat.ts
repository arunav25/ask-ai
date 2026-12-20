import { computed, ref } from 'vue'
import * as defaultApi from '../api/client'
import { ApiError, type ChatMessage, type ConversationSummary, type Run, type StepStatus, type TurnEvent } from '../api/client'
import { type ConversationIdStore, localConversationStore } from '../storage'

export type ChatApi = Pick<typeof defaultApi, 'streamTurn' | 'resumeTurn' | 'getTurn' | 'listConversations' | 'getConversation'> &
  Partial<Pick<typeof defaultApi, 'approveConfirmation' | 'declineConfirmation' | 'getPendingConfirmation' | 'retryFailedSteps'>>

export interface Decision {
  state: 'working' | 'approved' | 'declined' | 'stale' | 'error'
  message?: string
}
export interface Retry {
  state: 'working' | 'done' | 'error'
  message?: string
}
export type TurnPhase = 'idle' | 'sending' | 'streaming' | 'done' | 'error' | 'dropped'
export interface LiveStep {
  id: string
  name: string
  status: StepStatus | 'running'
  reason?: string
}
export interface TurnState {
  phase: TurnPhase
  turnId?: string
  /** Text of the request in flight or failed. Kept so a failed send can be repeated or edited. */
  draft: string
  error?: { code: string; message: string; retryable: boolean }
}

const RETRY_DELAYS = [300, 900, 2000]
const NOT_RETRYABLE = new Set(['validation_error', 'turn_conflict', 'not_found', 'too_many_streams', 'payload_too_large', 'stream_unsupported'])
const newId = (): string => globalThis.crypto.randomUUID()
const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError'

export function useChat(
  api: ChatApi = defaultApi,
  store: ConversationIdStore = localConversationStore,
  timers: { sleep(ms: number): Promise<void> } = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
) {
  const conversations = ref<ConversationSummary[]>([])
  const activeId = ref<string | null>(store.get())
  const messages = ref<ChatMessage[]>([])
  /** Runs by assistant message id. They come from history and from the stream. */
  const runs = ref<Record<string, Run>>({})
  const turn = ref<TurnState>({ phase: 'idle', draft: '' })
  const liveSteps = ref<LiveStep[]>([])
  const phaseText = ref('')
  const loading = ref(false)
  const loadError = ref<{ code: string; message: string } | null>(null)
  /** What happened to each confirmation card, by confirmation id. The token never leaves this memory. */
  const decisions = ref<Record<string, Decision>>({})
  const retries = ref<Record<string, Retry>>({})

  let generation = 0
  let abort: AbortController | undefined
  let pending: { turnId: string; text: string; conversationId?: string } | undefined

  const busy = computed(() => turn.value.phase === 'sending' || turn.value.phase === 'streaming')
  const status = computed<'idle' | 'loading' | 'error'>(() => (busy.value || loading.value ? 'loading' : turn.value.phase === 'error' || turn.value.phase === 'dropped' ? 'error' : 'idle'))
  const error = computed(() => turn.value.error ?? loadError.value)

  async function loadList(): Promise<void> {
    try {
      conversations.value = (await api.listConversations()).items
    } catch {
      // The list is optional. The chat still works without it.
    }
  }

  function setHistory(list: ChatMessage[]): void {
    messages.value = list.map((m) => ({ ...m, run: undefined }))
    const next: Record<string, Run> = {}
    for (const m of list) if (m.run) next[m.id] = m.run
    runs.value = next
  }

  /** Loads the active conversation. An unknown id is forgotten, not shown as an error. */
  async function load(): Promise<void> {
    await loadList()
    const id = activeId.value
    if (!id) return
    const gen = ++generation
    loading.value = true
    try {
      const conv = await api.getConversation(id)
      if (gen !== generation) return
      setHistory(conv.messages)
      await restorePending()
    } catch (e) {
      if (gen !== generation) return
      if (e instanceof ApiError && e.status === 404) {
        store.clear()
        activeId.value = null
        messages.value = []
      } else {
        loadError.value = e instanceof ApiError ? { code: e.code, message: e.message } : { code: 'unknown', message: 'Could not load this conversation.' }
      }
    } finally {
      if (gen === generation) loading.value = false
    }
  }

  async function select(id: string): Promise<void> {
    if (id === activeId.value && messages.value.length) return
    cancelStream()
    activeId.value = id
    store.set(id)
    messages.value = []
    runs.value = {}
    liveSteps.value = []
    turn.value = { phase: 'idle', draft: '' }
    pending = undefined
    loadError.value = null
    await load()
  }

  function newChat(): void {
    cancelStream()
    generation++
    activeId.value = null
    store.clear()
    messages.value = []
    runs.value = {}
    liveSteps.value = []
    turn.value = { phase: 'idle', draft: '' }
    pending = undefined
    loadError.value = null
  }

  function cancelStream(): void {
    abort?.abort()
    abort = undefined
  }

  /** After a reload the card comes back from the server, with a new token. A card that is no longer pending becomes read only. */
  async function restorePending(): Promise<void> {
    const id = activeId.value
    if (!id || !api.getPendingConfirmation) return
    const last = [...messages.value].reverse().find((m) => m.role === 'assistant')
    const stored = last ? runs.value[last.id] : undefined
    try {
      const confirmation = await api.getPendingConfirmation(id)
      if (id !== activeId.value) return
      if (confirmation && last) {
        runs.value = {
          ...runs.value,
          [last.id]: stored?.confirmation?.id === confirmation.id ? { ...stored, confirmation } : { status: 'awaiting_confirmation', steps: stored?.steps ?? [], counts: stored?.counts ?? { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0 }, confirmation },
        }
        decisions.value = Object.fromEntries(Object.entries(decisions.value).filter(([k]) => k !== confirmation.id))
      }
    } catch {
      // The card is optional on reload. The conversation still works.
    }
  }

  function fail(code: string, message: string, retryable: boolean): void {
    turn.value = { ...turn.value, phase: code === 'stream_dropped' ? 'dropped' : 'error', error: { code, message, retryable } }
    liveSteps.value = []
  }

  const failFrom = (e: unknown): void => {
    if (e instanceof ApiError) fail(e.code, e.message, !NOT_RETRYABLE.has(e.code) && e.status !== 400 && e.status !== 404 && e.status !== 409 && e.status !== 429)
    else fail('unknown', 'Something went wrong.', true)
  }

  /** Applies one event. Returns true when the turn is over. */
  function apply(e: TurnEvent, gen: number): boolean {
    if (gen !== generation) return true
    switch (e.type) {
      case 'turn_started': {
        if (activeId.value !== e.conversationId) {
          activeId.value = e.conversationId
          store.set(e.conversationId)
        }
        // The local copy of the user message is replaced by the stored one.
        const rest = messages.value.filter((m) => m.id !== e.userMessage.id && !(m.id.startsWith('local-') && (m.id === `local-${e.turnId}` || m.content === e.userMessage.content)))
        messages.value = [...rest, e.userMessage]
        turn.value = { ...turn.value, phase: 'streaming', error: undefined }
        phaseText.value = 'Working on your request'
        return false
      }
      case 'phase':
        phaseText.value = e.phase === 'planning' ? 'Understanding your request' : 'Running the steps'
        return false
      case 'step': {
        const s: LiveStep = { id: e.step.id, name: e.step.name, status: e.step.status, reason: e.step.reason }
        const i = liveSteps.value.findIndex((x) => x.id === s.id)
        liveSteps.value = i < 0 ? [...liveSteps.value, s] : liveSteps.value.map((x, n) => (n === i ? s : x))
        return false
      }
      case 'confirmation_required':
        return false
      case 'done': {
        messages.value = [...messages.value.filter((m) => m.id !== e.assistantMessage.id), { ...e.assistantMessage, run: undefined }]
        runs.value = { ...runs.value, [e.assistantMessage.id]: e.run }
        liveSteps.value = []
        phaseText.value = ''
        turn.value = { phase: 'done', turnId: turn.value.turnId, draft: '' }
        pending = undefined
        return true
      }
      case 'error':
        fail(e.code, e.message, e.retryable)
        return true
    }
  }

  /** Reads events until the turn ends. A stream that ends or breaks first is resumed from the last event id. */
  async function consume(first: AsyncIterable<TurnEvent>, turnId: string): Promise<void> {
    const gen = generation
    let lastSeq = 0
    let source: AsyncIterable<TurnEvent> = first
    for (let attempt = 0; ; attempt++) {
      try {
        for await (const e of source) {
          lastSeq = Math.max(lastSeq, e.seq)
          if (apply(e, gen)) {
            if (gen === generation) await afterTurn()
            return
          }
        }
        if (gen !== generation) return
        throw new ApiError('stream_dropped', 'The connection was lost.', 0)
      } catch (e) {
        if (isAbort(e) || gen !== generation) return
        if (!(e instanceof ApiError) || e.code !== 'stream_dropped') {
          failFrom(e)
          return
        }
        if (attempt >= RETRY_DELAYS.length) {
          fail('stream_dropped', 'Connection lost. The request may still be running. Check the result.', true)
          return
        }
        phaseText.value = 'Connection lost. Reconnecting'
        await timers.sleep(RETRY_DELAYS[attempt] as number)
        if (gen !== generation) return
        abort = new AbortController()
        source = api.resumeTurn(turnId, lastSeq, abort.signal)
      }
    }
  }

  async function afterTurn(): Promise<void> {
    const last = [...messages.value].reverse().find((m) => m.role === 'assistant')
    if (last && runs.value[last.id]?.confirmation?.status === 'pending' && runs.value[last.id]?.status === 'awaiting_confirmation') await restorePending()
    await loadList()
  }

  /** Sends a request. The same turn id is reused by Retry, so the server never repeats finished work. */
  async function start(text: string, turnId: string, conversationId: string | undefined): Promise<void> {
    cancelStream()
    abort = new AbortController()
    ++generation
    const isRetry = pending?.turnId === turnId
    pending = { turnId, text, conversationId }
    turn.value = { phase: 'sending', turnId, draft: text }
    phaseText.value = 'Sending'
    liveSteps.value = []
    // Show the user message at once. It is replaced by the stored one when the turn starts.
    if (!isRetry) {
      messages.value = [...messages.value, { id: `local-${turnId}`, role: 'user', content: text, createdAt: new Date().toISOString() }]
    }
    await consume(api.streamTurn({ message: text, conversationId, turnId }, abort.signal), turnId)
  }

  async function send(text: string): Promise<void> {
    const message = text.trim()
    if (!message || busy.value) return
    await start(message, newId(), activeId.value ?? undefined)
  }

  /** Repeats the failed or interrupted request under the same turn id. */
  async function retry(): Promise<void> {
    if (!pending || busy.value) return
    await start(pending.text, pending.turnId, pending.conversationId)
  }

  /** After a lost connection: ask the server what happened, then show the stored result. Nothing is repeated. */
  async function checkStatus(): Promise<void> {
    const turnId = pending?.turnId ?? turn.value.turnId
    if (!turnId) return
    try {
      const st = await api.getTurn(turnId)
      if (st.status === 'running') {
        abort = new AbortController()
        turn.value = { ...turn.value, phase: 'streaming', error: undefined }
        await consume(api.resumeTurn(turnId, 0, abort.signal), turnId)
      } else if (st.status === 'done') {
        pending = undefined
        turn.value = { phase: 'done', turnId, draft: '' }
        activeId.value = st.conversationId
        store.set(st.conversationId)
        liveSteps.value = []
        generation++
        const conv = await api.getConversation(st.conversationId)
        setHistory(conv.messages)
        await restorePending()
        await loadList()
      } else if (st.status === 'failed' && st.error?.retryable) {
        fail(st.error.code, 'The model could not answer. Nothing was changed.', true)
      } else {
        fail('interrupted', 'The server stopped before this request finished. It was not repeated. Ask again if you still need it.', false)
      }
    } catch (e) {
      failFrom(e)
    }
  }

  /** Approve or decline. One decision at a time per card, so a double click sends one request. */
  async function decide(messageId: string, action: 'approve' | 'decline'): Promise<void> {
    const c = runs.value[messageId]?.confirmation
    const call = action === 'approve' ? api.approveConfirmation : api.declineConfirmation
    const conversationId = activeId.value
    if (!c?.token || !conversationId || !call || decisions.value[c.id]?.state === 'working') return
    const set = (d: Decision): void => {
      decisions.value = { ...decisions.value, [c.id]: d }
    }
    set({ state: 'working' })
    try {
      const res = await call({ id: c.id, token: c.token, conversationId })
      if (conversationId !== activeId.value) return
      messages.value = [...messages.value.filter((m) => m.id !== res.assistantMessage.id), { ...res.assistantMessage, run: undefined }]
      runs.value = { ...runs.value, [res.assistantMessage.id]: res.run }
      set({ state: action === 'approve' ? 'approved' : 'declined' })
      await loadList()
    } catch (e) {
      if (!(e instanceof ApiError)) {
        set({ state: 'error', message: 'Something went wrong. Nothing was confirmed. Try again.' })
        return
      }
      if (e.code === 'network_error') {
        set({ state: 'error', message: `${e.message} Nothing was confirmed. Try again.` })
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

  /** Retries the failed steps of a finished run. One retry at a time per card. */
  async function retryFailed(messageId: string): Promise<void> {
    const confirmationId = runs.value[messageId]?.confirmationId
    const conversationId = activeId.value
    if (!confirmationId || !conversationId || !api.retryFailedSteps || retries.value[messageId]?.state === 'working') return
    const set = (r: Retry | undefined): void => {
      retries.value = { ...retries.value, [messageId]: r as Retry }
    }
    set({ state: 'working' })
    try {
      const res = await api.retryFailedSteps({ id: confirmationId, conversationId })
      if (conversationId !== activeId.value) return
      messages.value = [...messages.value, { ...res.assistantMessage, run: undefined }]
      runs.value = { ...runs.value, [res.assistantMessage.id]: res.run }
      set({ state: 'done' })
      await loadList()
    } catch (e) {
      set({ state: 'error', message: e instanceof ApiError ? `${e.message} Nothing was repeated.` : 'Something went wrong. Check the result before trying again.' })
    }
  }

  /** Asks the server for the current pending confirmation after a stale or failed decision. */
  async function refresh(): Promise<void> {
    await restorePending()
  }

  return { conversations, activeId, messages, runs, turn, liveSteps, phaseText, status, error, decisions, busy, loadList, load, select, newChat, send, retry, checkStatus, decide, refresh, retryFailed, retries }
}

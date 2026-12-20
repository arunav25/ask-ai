import { vi } from 'vitest'
import type { ChatMessage, Run, TurnEvent } from '../src/api/client'
import { ApiError } from '../src/api/client'
import type { ConversationIdStore } from '../src/storage'

export const msg = (id: string, role: 'user' | 'assistant', content: string): ChatMessage => ({ id, role, content, createdAt: 't' })
export const counts = { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0 }
export const answerRun = (status = 'answered'): Run => ({ status, steps: [], counts })

export function memoryStore(initial: string | null = null): ConversationIdStore {
  let v = initial
  return { get: () => v, set: (x) => (v = x), clear: () => (v = null) }
}

type Item = Omit<TurnEvent, 'seq'> | Error
/** An event source that yields the given events, numbered from `from`, and throws when it meets an Error. */
export async function* source(items: Item[], from = 1): AsyncGenerator<TurnEvent> {
  let seq = from
  for (const it of items) {
    if (it instanceof Error) throw it
    yield { ...it, seq: seq++ } as TurnEvent
  }
}

export const started = (turnId = 't', conversationId = 'c1', content = 'hi'): Omit<TurnEvent, 'seq'> => ({ type: 'turn_started', turnId, conversationId, userMessage: msg('u1', 'user', content) }) as never
export const done = (text = 'hello', run: Run = answerRun()): Omit<TurnEvent, 'seq'> => ({ type: 'done', assistantMessage: msg('a1', 'assistant', text), run, latencyMs: 1 }) as never
export const dropped = (): ApiError => new ApiError('stream_dropped', 'The connection was lost.', 0)

export function fakeApi() {
  return {
    streamTurn: vi.fn(),
    resumeTurn: vi.fn(),
    getTurn: vi.fn(),
    listConversations: vi.fn().mockResolvedValue({ items: [] }),
    getConversation: vi.fn().mockResolvedValue({ id: 'c1', messages: [] }),
    approveConfirmation: vi.fn(),
    declineConfirmation: vi.fn(),
    getPendingConfirmation: vi.fn().mockResolvedValue(null),
  }
}
export const instant = { sleep: () => Promise.resolve() }

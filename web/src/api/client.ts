import { readSse } from './sse'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  /** Public run of an assistant message, from stored history. */
  run?: Run | null
  runOmitted?: boolean
}
export type StepStatus = 'succeeded' | 'failed' | 'skipped' | 'blocked' | 'needs_input' | 'awaiting_confirmation' | 'declined' | 'cancelled'
export interface RunStep {
  id: string
  actionId: string
  name: string
  status: StepStatus
  outcome?: string
  verified: 'yes' | 'no' | 'not_available'
  reason?: string
  summary?: Record<string, string | number | boolean | null>
  targets?: string[]
  errorClass?: 'definite' | 'conflict' | 'transient' | 'uncertain'
  attempts?: number
  unconfirmed?: boolean
  retryable?: boolean
}
export interface FailureGroup {
  reason: string
  class: 'definite' | 'conflict' | 'transient' | 'uncertain'
  count: number
  retryable: boolean
  action: string
}
export interface Confirmation {
  id: string
  token?: string
  status: 'pending' | 'approved' | 'declined' | 'superseded' | 'expired' | 'consumed'
  operation: string
  reasons: string[]
  count: number
  examples: Array<{ id: string; label: string }>
  /** J4: the lead to rep list computed by the server. Approval runs exactly this. */
  assignments?: Array<{ leadId: string; ownerId: string }>
  unknownScope: boolean
  expiresAt: string
}
export interface Run {
  status: string
  confirmation?: Confirmation
  clarification?: { question: string; options?: Array<{ id: string; label: string }> }
  steps: RunStep[]
  counts: { succeeded: number; failed: number; skipped: number; blocked: number; pending: number; awaiting?: number; declined?: number; cancelled?: number; unconfirmed?: number; retryable?: number }
  failures?: FailureGroup[]
  confirmationId?: string
  traceId?: string
}
export interface ChatResponse {
  run?: Run
  conversationId: string
  userMessage: ChatMessage
  assistantMessage: ChatMessage
}
export interface ConversationResponse {
  id: string
  messages: ChatMessage[]
}

export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
  messageCount: number
  status: 'idle' | 'awaiting_confirmation'
}
export interface LiveStepEvent {
  id: string
  actionId: string
  name: string
  status: StepStatus | 'running'
  outcome?: string
  verified?: string
  reason?: string
}
export type TurnEvent = { seq: number } & (
  | { type: 'turn_started'; turnId: string; conversationId: string; userMessage: ChatMessage }
  | { type: 'phase'; phase: 'planning' | 'executing' }
  | { type: 'step'; step: LiveStepEvent }
  | { type: 'confirmation_required'; confirmation: Confirmation }
  | { type: 'done'; assistantMessage: ChatMessage; run: Run; latencyMs: number }
  | { type: 'error'; code: string; message: string; retryable: boolean }
)
export interface TurnStatusResponse {
  turnId: string
  conversationId: string
  status: 'running' | 'done' | 'failed' | 'interrupted'
  userMessageId: string | null
  assistantMessageId: string | null
  error?: { code: string; retryable: boolean }
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    public details?: { conversationId?: string } & Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError'

async function fail(res: Response): Promise<never> {
  const data: unknown = await res.json().catch(() => null)
  const err = (data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error
  throw new ApiError(err?.code ?? 'http_error', err?.message ?? `Request failed (${res.status}).`, res.status, err?.details)
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError('network_error', 'Could not reach the server.', 0)
  }
  if (!res.ok) return fail(res)
  return (await res.json().catch(() => null)) as T
}

async function* events(url: string, init: RequestInit): AsyncGenerator<TurnEvent> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError('network_error', 'Could not reach the server.', 0)
  }
  if (!res.ok) await fail(res)
  if (!res.body) throw new ApiError('stream_unsupported', 'This browser cannot read the progress stream.', 0)
  try {
    for await (const f of readSse(res.body)) yield JSON.parse(f.data) as TurnEvent
  } catch (e) {
    if (isAbort(e)) throw e
    throw new ApiError('stream_dropped', 'The connection was lost.', 0)
  }
}

/** Starts or repeats a turn. The same turn id is safe to send again: the server never repeats finished work. */
export function streamTurn(body: { message: string; conversationId?: string; turnId: string }, signal?: AbortSignal): AsyncIterable<TurnEvent> {
  return events('/api/chat/stream', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal })
}

/** Replays events after `after`, then follows the live turn. It never starts work. */
export function resumeTurn(turnId: string, after: number, signal?: AbortSignal): AsyncIterable<TurnEvent> {
  return events(`/api/turns/${encodeURIComponent(turnId)}/events?after=${after}`, { headers: { accept: 'text/event-stream' }, signal })
}

export function getTurn(turnId: string, signal?: AbortSignal): Promise<TurnStatusResponse> {
  return request<TurnStatusResponse>(`/api/turns/${encodeURIComponent(turnId)}`, { signal })
}

export function listConversations(signal?: AbortSignal): Promise<{ items: ConversationSummary[]; next?: string }> {
  return request('/api/conversations?limit=50', { signal })
}

export function sendChat(body: { message: string; conversationId?: string }, signal?: AbortSignal): Promise<ChatResponse> {
  return request<ChatResponse>('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
}

export function getConversation(id: string, signal?: AbortSignal): Promise<ConversationResponse> {
  return request<ConversationResponse>(`/api/conversations/${encodeURIComponent(id)}`, { signal })
}

export interface DecisionResponse {
  run: Run
  assistantMessage: ChatMessage
  replayed?: boolean
}

const postInit = (body: unknown) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) satisfies RequestInit

export function approveConfirmation(c: { id: string; token: string; conversationId: string }): Promise<DecisionResponse> {
  return request<DecisionResponse>(`/api/confirmations/${encodeURIComponent(c.id)}/approve`, postInit({ conversationId: c.conversationId, token: c.token }))
}

export function declineConfirmation(c: { id: string; token: string; conversationId: string }): Promise<DecisionResponse> {
  return request<DecisionResponse>(`/api/confirmations/${encodeURIComponent(c.id)}/decline`, postInit({ conversationId: c.conversationId, token: c.token }))
}

/** Runs only the failed steps that are safe to repeat. Finished steps are not written again. */
export function retryFailedSteps(c: { id: string; conversationId: string }): Promise<DecisionResponse & { retried: number }> {
  return request<DecisionResponse & { retried: number }>(`/api/confirmations/${encodeURIComponent(c.id)}/retry-failed`, postInit({ conversationId: c.conversationId }))
}

/** Stops the run that is executing in this conversation. */
export function cancelRun(conversationId: string): Promise<{ cancelled: boolean }> {
  return request<{ cancelled: boolean }>(`/api/conversations/${encodeURIComponent(conversationId)}/cancel`, postInit({}))
}

/** Returns the pending confirmation with a new token. The old token stops working. */
export async function getPendingConfirmation(conversationId: string, signal?: AbortSignal): Promise<Confirmation | null> {
  const r = await request<{ confirmation: Confirmation | null }>(`/api/conversations/${encodeURIComponent(conversationId)}/confirmation`, { signal })
  return r.confirmation
}

/** The latest committed benchmark report. 404 means none was generated yet. */
export const getLatestBenchmark = (): Promise<import('../benchTypes').BenchReport> => request('/api/benchmarks/latest')

/** Summaries of the committed live runs, oldest first. An empty list means none is committed. */
export const getLiveBenchmarks = (): Promise<{ runs: import('../benchTypes').LiveRunSummary[] }> => request('/api/benchmarks/live')

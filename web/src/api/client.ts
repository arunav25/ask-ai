export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}
export type StepStatus = 'succeeded' | 'failed' | 'skipped' | 'blocked' | 'needs_input' | 'awaiting_confirmation' | 'declined'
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
}
export interface Confirmation {
  id: string
  token?: string
  status: 'pending' | 'approved' | 'declined' | 'superseded' | 'expired' | 'consumed'
  operation: string
  reasons: string[]
  count: number
  examples: Array<{ id: string; label: string }>
  unknownScope: boolean
  expiresAt: string
}
export interface Run {
  status: string
  confirmation?: Confirmation
  clarification?: { question: string; options?: Array<{ id: string; label: string }> }
  steps: RunStep[]
  counts: { succeeded: number; failed: number; skipped: number; blocked: number; pending: number; awaiting?: number; declined?: number }
  traceId: string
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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new ApiError('network_error', 'Could not reach the server.', 0)
  }
  const data: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error
    throw new ApiError(err?.code ?? 'http_error', err?.message ?? `Request failed (${res.status}).`, res.status, err?.details)
  }
  return data as T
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

/** Returns the pending confirmation with a new token. The old token stops working. */
export async function getPendingConfirmation(conversationId: string, signal?: AbortSignal): Promise<Confirmation | null> {
  const r = await request<{ confirmation: Confirmation | null }>(`/api/conversations/${encodeURIComponent(conversationId)}/confirmation`, { signal })
  return r.confirmation
}

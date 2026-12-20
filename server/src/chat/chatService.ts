import type { Config } from '../config.js'
import { AppError, fromLlmError } from '../errors.js'
import { LlmError, type LlmProvider, type LlmUsage } from '../llm/types.js'
import { callWithTimeout } from '../llm/withTimeout.js'
import type { ConversationRepo, Message } from '../storage/conversationRepo.js'

export const SYSTEM_PROMPT =
  'You are Ask AI, an assistant for a simulated CRM. Answer briefly. You cannot perform actions yet.'

export interface ChatTurnResult {
  conversationId: string
  userMessage: Message
  assistantMessage: Message
  usage: LlmUsage
  latencyMs: number
}

export interface ChatService {
  turn(input: { conversationId?: string; message: string; signal?: AbortSignal }): Promise<ChatTurnResult>
}

export function createChatService(deps: {
  repo: ConversationRepo
  provider: LlmProvider
  cfg: Pick<Config, 'ASK_AI_HISTORY_LIMIT' | 'ASK_AI_LLM_TIMEOUT_MS'>
}): ChatService {
  const { repo, provider, cfg } = deps
  return {
    async turn({ conversationId, message, signal }) {
      let id = conversationId
      if (id !== undefined) {
        if (!repo.get(id)) throw new AppError('not_found', 'Conversation not found', 404)
      } else {
        id = repo.create().id
      }
      // The user message is committed before the model call so it survives a provider failure.
      const userMessage = repo.appendMessage(id, 'user', message)
      const history = repo.messages(id, { limit: cfg.ASK_AI_HISTORY_LIMIT })
      let res
      try {
        res = await callWithTimeout(cfg.ASK_AI_LLM_TIMEOUT_MS, signal, (s) =>
          provider.complete({
            messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history.map((m) => ({ role: m.role, content: m.content }))],
            signal: s,
          }),
        )
      } catch (e) {
        const details = { conversationId: id, userMessageId: userMessage.id }
        if (e instanceof LlmError) throw fromLlmError(e, details)
        throw new AppError('llm_error', 'The model could not answer.', 502, details)
      }
      const assistantMessage = repo.appendMessage(id, 'assistant', res.text)
      return { conversationId: id, userMessage, assistantMessage, usage: res.usage, latencyMs: res.latencyMs }
    },
  }
}

import type { Config } from '../config.js'
import { AppError, fromLlmError } from '../errors.js'
import { microsToUsd } from '../llm/cost.js'
import { type LlmLedger, createLedgerSink } from '../llm/ledger.js'
import { type AttemptRecord, type LlmClient, LlmError, type LlmOutput, type LlmUsage } from '../llm/types.js'
import type { IdGenerator } from '../runtime.js'
import type { ConversationRepo, Message } from '../storage/conversationRepo.js'

export const SYSTEM_PROMPT =
  'You are Ask AI, an assistant for a simulated CRM. Answer briefly. You cannot perform actions yet.'

export interface ChatTurnResult {
  conversationId: string
  userMessage: Message
  assistantMessage: Message
  usage: LlmUsage & { calls: number; costUsd: number }
  latencyMs: number
}

export interface ChatService {
  turn(input: { conversationId?: string; message: string; signal?: AbortSignal }): Promise<ChatTurnResult>
}

/** A chat answer must be non-empty text. An empty answer is repaired once, then rejected. */
const validateText = (o: LlmOutput) =>
  o.kind === 'text' && o.text.trim().length > 0 ? null : [{ code: 'empty_answer' }]

export function createChatService(deps: {
  repo: ConversationRepo
  llm: LlmClient
  ids: IdGenerator
  ledger?: LlmLedger
  log?: (e: object) => void
  cfg: Pick<
    Config,
    'ASK_AI_HISTORY_LIMIT' | 'ASK_AI_LLM_TIMEOUT_MS' | 'ASK_AI_LLM_MAX_TOKENS'
  >
}): ChatService {
  const { repo, llm, cfg, ledger, ids } = deps
  const log = deps.log ?? (() => {})
  const ledgerSink = ledger && createLedgerSink(ledger, log)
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
      const requestId = ids.next()
      const attempts: AttemptRecord[] = []
      const finish = (f: { success: boolean; errorCode?: LlmError['code']; capHit?: LlmError['info']['capHit']; latencyMs: number }) => {
        if (!ledger) return
        try {
          ledger.finishRequest({ requestId, ...f })
        } catch {
          log({ event: 'ledger_write_failed', kind: 'request' })
        }
      }
      let res
      const t0 = performance.now()
      try {
        res = await llm.complete(
          {
            system: [{ text: SYSTEM_PROMPT, cache: true }],
            messages: history.map((m) => ({ role: m.role, content: m.content })),
            maxTokens: cfg.ASK_AI_LLM_MAX_TOKENS,
            timeoutMs: cfg.ASK_AI_LLM_TIMEOUT_MS,
            signal,
            requestId,
            purpose: 'chat',
            validate: validateText,
          },
          {
            sink: {
              onAttempt(r) {
                attempts.push(r)
                ledgerSink?.onAttempt(r)
              },
            },
          },
        )
      } catch (e) {
        const details = { conversationId: id, userMessageId: userMessage.id }
        const latencyMs = performance.now() - t0
        if (e instanceof LlmError) {
          finish({ success: false, errorCode: e.code, capHit: e.info.capHit, latencyMs })
          throw fromLlmError(e, details)
        }
        finish({ success: false, errorCode: 'provider_error', latencyMs })
        throw new AppError('llm_error', 'The model could not answer.', 502, details)
      }
      finish({ success: true, latencyMs: res.latencyMs })
      const text = res.output.kind === 'text' ? res.output.text : ''
      const assistantMessage = repo.appendMessage(id, 'assistant', text)
      const costMicros = attempts.reduce((n, a) => n + a.costMicros, 0)
      return {
        conversationId: id,
        userMessage,
        assistantMessage,
        usage: { ...res.usage, calls: res.calls, costUsd: microsToUsd(costMicros) },
        latencyMs: res.latencyMs,
      }
    },
  }
}

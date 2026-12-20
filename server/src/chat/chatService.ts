import type { Workspace } from '../registry/types.js'
import type { Config } from '../config.js'
import { AppError, fromLlmError } from '../errors.js'
import { type LlmLedger, createLedgerSink } from '../llm/ledger.js'
import { LlmError, type LlmUsage } from '../llm/types.js'
import type { Actor } from '../registry/types.js'
import type { IdGenerator } from '../runtime.js'
import type { RunControl } from '../agent/recovery/runControl.js'
import type { Agent } from '../agent/agent.js'
import { type TurnLock, createTurnLock } from '../agent/turnLock.js'
import type { RunView, TurnProgress } from '../agent/types.js'
import { toStoredRun } from './runStore.js'
import type { ConversationRepo, Message } from '../storage/conversationRepo.js'
import type { Db } from '../storage/db.js'

export interface ChatTurnResult {
  conversationId: string
  userMessage: Message
  assistantMessage: Message
  usage: LlmUsage & { calls: number; costUsd: number }
  latencyMs: number
  run: RunView
}

export interface ChatService {
  turn(input: {
    conversationId?: string
    message: string
    signal?: AbortSignal
    actor?: Actor
    /** Reuse this stored user message instead of adding one. Only for a rerun after a failure before any plan. */
    resumeUserMessageId?: string
    /** Called once the user message is committed. */
    onStart?: (s: { conversationId: string; userMessage: Message }) => void
    onEvent?: (e: TurnProgress) => void
  }): Promise<ChatTurnResult>
}

export function createChatService(deps: {
  db: Db
  repo: ConversationRepo
  agent: Agent
  ids: IdGenerator
  ledger?: LlmLedger
  lock?: TurnLock
  control?: RunControl
  log?: (e: object) => void
  workspace?: Workspace
  cfg: Pick<Config, 'ASK_AI_HISTORY_LIMIT'>
}): ChatService {
  const { repo, agent, cfg, ledger, ids, db } = deps
  const log = deps.log ?? (() => {})
  const lock = deps.lock ?? createTurnLock()
  const ledgerSink = ledger && createLedgerSink(ledger, log)
  return {
    async turn({ conversationId, message, signal, actor, resumeUserMessageId, onStart, onEvent }) {
      let id = conversationId
      if (id !== undefined) {
        if (!(actor ? repo.getFor(id, actor.id) : repo.get(id))) throw new AppError('not_found', 'Conversation not found', 404)
      } else {
        id = repo.create(actor?.id).id
      }
      const convId = id
      // Turns of one conversation run one after another, so context and idempotency stay consistent.
      return lock.run(convId, async () => {
        // The user message is committed before the model call so it survives a provider failure.
        const reused = resumeUserMessageId ? repo.messages(convId).find((m) => m.id === resumeUserMessageId && m.role === 'user') : undefined
        const userMessage = reused ?? repo.appendMessage(convId, 'user', message)
        try {
          onStart?.({ conversationId: convId, userMessage })
        } catch {
          // A subscriber error must never break a turn.
        }
        const history = repo.messages(convId, { limit: cfg.ASK_AI_HISTORY_LIMIT })
        const requestId = ids.next()
        const finish = (f: { success: boolean; errorCode?: LlmError['code']; capHit?: LlmError['info']['capHit']; latencyMs: number }) => {
          if (!ledger) return
          try {
            ledger.finishRequest({ requestId, ...f })
          } catch {
            log({ event: 'ledger_write_failed', kind: 'request' })
          }
        }
        const t0 = performance.now()
        let outcome
        const run = deps.control?.begin(convId, signal)
        try {
          outcome = await agent.turn({
            conversationId: convId,
            userMessageId: userMessage.id,
            message,
            history: history.map((m) => ({ role: m.role, content: m.content })),
            requestId,
            actor,
            workspace: deps.workspace,
            signal: run?.signal ?? signal,
            onEvent,
            call: { sink: ledgerSink },
          })
        } catch (e) {
          const details = { conversationId: convId, userMessageId: userMessage.id }
          const latencyMs = performance.now() - t0
          if (e instanceof LlmError) {
            finish({ success: false, errorCode: e.code, capHit: e.info.capHit, latencyMs })
            throw fromLlmError(e, details)
          }
          finish({ success: false, errorCode: 'provider_error', latencyMs })
          throw new AppError('llm_error', 'The model could not answer.', 502, details)
        } finally {
          run?.end()
        }
        finish({ success: !outcome.llmFailure, ...outcome.llmFailure, latencyMs: outcome.latencyMs })
        const assistantMessage = db.transaction(() => {
          const m = repo.appendMessage(convId, 'assistant', outcome.text, toStoredRun(outcome.run))
          outcome.commit()
          return m
        })
        return {
          conversationId: convId,
          userMessage,
          assistantMessage,
          usage: outcome.usage,
          latencyMs: outcome.latencyMs,
          run: outcome.run,
        }
      })
    },
  }
}

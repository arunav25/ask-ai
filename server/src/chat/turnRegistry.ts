import { createHash } from 'node:crypto'
import type { TurnProgress } from '../agent/types.js'
import { AppError } from '../errors.js'
import type { Actor } from '../registry/types.js'
import type { Clock } from '../runtime.js'
import type { ConversationRepo } from '../storage/conversationRepo.js'
import type { Db } from '../storage/db.js'
import type { ChatService } from './chatService.js'
import { type StoredRun, parseStoredRun, toStoredRun } from './runStore.js'

export interface PublicMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}
export type TurnStepEvent = {
  id: string
  actionId: string
  name: string
  status: 'running' | 'succeeded' | 'failed' | 'skipped' | 'blocked' | 'needs_input' | 'awaiting_confirmation' | 'declined' | 'cancelled'
  outcome?: string
  verified?: string
  reason?: string
}
export type TurnEvent = { seq: number } & (
  | { type: 'turn_started'; turnId: string; conversationId: string; userMessage: PublicMessage }
  | { type: 'phase'; phase: 'planning' | 'executing' }
  | { type: 'step'; step: TurnStepEvent }
  | { type: 'confirmation_required'; confirmation: NonNullable<StoredRun['confirmation']> }
  | { type: 'done'; assistantMessage: PublicMessage; run: StoredRun; latencyMs: number }
  | { type: 'error'; code: string; message: string; retryable: boolean }
)
type Body = TurnEvent extends infer E ? (E extends { seq: number } ? Omit<E, 'seq'> : never) : never

export const isTerminal = (e: TurnEvent): boolean => e.type === 'done' || e.type === 'error'

export type TurnStatus = 'running' | 'done' | 'failed' | 'interrupted'
export interface TurnStatusView {
  turnId: string
  conversationId: string
  status: TurnStatus
  userMessageId: string | null
  assistantMessageId: string | null
  error?: { code: string; retryable: boolean }
}
export interface TurnHandle {
  /** Replays events with seq > after, then live events. Returns the unsubscribe function. */
  subscribe(after: number, onEvent: (e: TurnEvent) => void): () => void
  readonly settled: Promise<void>
}

interface TurnRow {
  actor_id: string
  turn_id: string
  conversation_id: string
  user_message_id: string | null
  assistant_message_id: string | null
  message_hash: string
  status: TurnStatus
  error_code: string | null
  retryable: number
}

interface Live {
  events: TurnEvent[]
  subs: Set<(e: TurnEvent) => void>
  finishedAt?: number
  settled: Promise<void>
}

export interface TurnRegistryOptions {
  bufferMax: number
  ttlMs: number
  maxStreamsPerActor: number
}

const INTERRUPTED = 'The server stopped before this request finished. Check the status. Nothing is repeated automatically.'

export interface TurnRegistry {
  /** Idempotent. New: runs. Running: attaches. Done: replays from storage. Failed before any plan: reruns. */
  start(a: { actor: Actor; turnId: string; conversationId?: string; message: string }): TurnHandle
  attach(a: { actor: Actor; turnId: string }): TurnHandle
  status(a: { actor: Actor; turnId: string }): TurnStatusView
  /** Counts a stream for the actor. Throws too_many_streams beyond the limit. Returns the release function. */
  acquire(actor: Actor): () => void
  markInterruptedOnBoot(): number
}

export function createTurnRegistry(deps: { db: Db; clock: Clock; repo: ConversationRepo; chat: ChatService; opts: TurnRegistryOptions; log?: (e: object) => void }): TurnRegistry {
  const { db, clock, repo, chat, opts } = deps
  const log = deps.log ?? (() => {})
  const live = new Map<string, Live>()
  const streams = new Map<string, number>()
  const key = (actorId: string, turnId: string): string => `${actorId}\n${turnId}`
  const hashOf = (conversationId: string | undefined, message: string): string =>
    createHash('sha256').update(`${conversationId ?? 'new'}\n${message}`).digest('hex')
  const pub = (m: { id: string; role: 'user' | 'assistant'; content: string; createdAt: string }): PublicMessage => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })
  const now = (): number => clock.now().getTime()

  const sweep = (): void => {
    const t = now()
    for (const [k, l] of live) if (l.finishedAt !== undefined && t - l.finishedAt > opts.ttlMs) live.delete(k)
  }
  const row = (actorId: string, turnId: string): TurnRow | undefined =>
    db.get<TurnRow>('SELECT * FROM turns WHERE actor_id = ? AND turn_id = ?', actorId, turnId)
  const setStatus = (actorId: string, turnId: string, status: TurnStatus, f: { errorCode?: string; retryable?: boolean; userMessageId?: string; assistantMessageId?: string } = {}): void => {
    db.run(
      `UPDATE turns SET status = ?, error_code = ?, retryable = ?, user_message_id = COALESCE(?, user_message_id), assistant_message_id = COALESCE(?, assistant_message_id), updated_at = ? WHERE actor_id = ? AND turn_id = ?`,
      status,
      f.errorCode ?? null,
      f.retryable ? 1 : 0,
      f.userMessageId ?? null,
      f.assistantMessageId ?? null,
      clock.now().toISOString(),
      actorId,
      turnId,
    )
  }

  /** A handle over fixed events, used to replay a finished turn from storage. No agent, model or handler runs. */
  function fixed(bodies: Body[]): TurnHandle {
    const events = bodies.map((b, i) => ({ ...b, seq: i + 1 }) as TurnEvent)
    return {
      settled: Promise.resolve(),
      subscribe(after, onEvent) {
        for (const e of events) if (e.seq > after) onEvent(e)
        return () => {}
      },
    }
  }

  function handleOf(l: Live): TurnHandle {
    return {
      settled: l.settled,
      subscribe(after, onEvent) {
        for (const e of [...l.events]) if (e.seq > after) onEvent(e)
        if (l.events.some(isTerminal)) return () => {}
        l.subs.add(onEvent)
        return () => l.subs.delete(onEvent)
      },
    }
  }

  function replayFromDb(r: TurnRow): TurnHandle {
    const msgs = repo.messages(r.conversation_id)
    const user = msgs.find((m) => m.id === r.user_message_id)
    const out: Body[] = []
    if (user) out.push({ type: 'turn_started', turnId: r.turn_id, conversationId: r.conversation_id, userMessage: pub(user) })
    if (r.status === 'done') {
      const asst = msgs.find((m) => m.id === r.assistant_message_id)
      const run = parseStoredRun(db.get<{ run_json: string | null }>('SELECT run_json FROM messages WHERE id = ?', r.assistant_message_id ?? '')?.run_json)
      if (asst && run) {
        if (run.confirmation) out.push({ type: 'confirmation_required', confirmation: run.confirmation })
        out.push({ type: 'done', assistantMessage: pub(asst), run, latencyMs: 0 })
        return fixed(out)
      }
    }
    if (r.status === 'failed') out.push({ type: 'error', code: r.error_code ?? 'llm_error', message: 'The model could not answer.', retryable: r.retryable === 1 })
    else out.push({ type: 'error', code: 'interrupted', message: INTERRUPTED, retryable: false })
    return fixed(out)
  }

  function run(a: { actor: Actor; turnId: string; conversationId: string; message: string; resumeUserMessageId?: string }): Live {
    const k = key(a.actor.id, a.turnId)
    const l: Live = { events: [], subs: new Set(), settled: Promise.resolve() }
    live.set(k, l)
    let seq = 0
    const emit = (b: Body): void => {
      const e = { ...b, seq: ++seq } as TurnEvent
      l.events.push(e)
      // Over the cap, the oldest step events go. The first and the final event stay. `done.run` is authoritative.
      if (l.events.length > opts.bufferMax) {
        const i = l.events.findIndex((x, n) => n > 0 && x.type === 'step')
        if (i > 0) l.events.splice(i, 1)
      }
      for (const s of [...l.subs]) {
        try {
          s(e)
        } catch {
          l.subs.delete(s)
        }
      }
      if (isTerminal(e)) {
        l.finishedAt = now()
        l.subs.clear()
      }
    }
    const progress = (p: TurnProgress): void => {
      if (p.type === 'phase') emit({ type: 'phase', phase: p.phase })
      else if (p.type === 'step_started') emit({ type: 'step', step: { ...p.step, status: 'running' } })
      else {
        const s = p.step
        emit({ type: 'step', step: { id: s.id, actionId: s.actionId, name: s.name, status: s.status, outcome: s.outcome, verified: s.verified, reason: s.reason } })
      }
    }
    l.settled = chat
      .turn({
        conversationId: a.conversationId,
        message: a.message,
        actor: a.actor,
        resumeUserMessageId: a.resumeUserMessageId,
        onStart: ({ conversationId, userMessage }) => {
          setStatus(a.actor.id, a.turnId, 'running', { userMessageId: userMessage.id })
          emit({ type: 'turn_started', turnId: a.turnId, conversationId, userMessage: pub(userMessage) })
        },
        onEvent: progress,
      })
      .then((r) => {
        const stored = toStoredRun(r.run)
        setStatus(a.actor.id, a.turnId, 'done', { assistantMessageId: r.assistantMessage.id })
        if (stored.confirmation) emit({ type: 'confirmation_required', confirmation: stored.confirmation })
        emit({ type: 'done', assistantMessage: pub(r.assistantMessage), run: stored, latencyMs: r.latencyMs })
      })
      .catch((e: unknown) => {
        // Only a model failure is safe to rerun: it happens before any plan exists, so no write could have run.
        const llm = e instanceof AppError && ['llm_error', 'llm_timeout', 'llm_invalid_output'].includes(e.code)
        if (llm) {
          const err = e as AppError
          setStatus(a.actor.id, a.turnId, 'failed', { errorCode: err.code, retryable: true })
          emit({ type: 'error', code: err.code, message: err.message, retryable: true })
        } else {
          log({ event: 'turn_failed', turnId: a.turnId })
          setStatus(a.actor.id, a.turnId, 'interrupted', { errorCode: 'internal_error' })
          emit({ type: 'error', code: 'internal_error', message: 'Something went wrong while handling this request. Check the status. Nothing is repeated automatically.', retryable: false })
        }
      })
    return l
  }

  return {
    start(a) {
      sweep()
      const k = key(a.actor.id, a.turnId)
      const hash = hashOf(a.conversationId, a.message)
      const existing = row(a.actor.id, a.turnId)
      if (existing) {
        if (existing.message_hash !== hash) throw new AppError('turn_conflict', 'This turn id was used for a different message.', 409)
        const l = live.get(k)
        if (existing.status === 'running') {
          if (l) return handleOf(l)
          setStatus(a.actor.id, a.turnId, 'interrupted', { errorCode: 'interrupted' })
          return replayFromDb({ ...existing, status: 'interrupted' })
        }
        if (existing.status === 'failed' && existing.retryable === 1) {
          setStatus(a.actor.id, a.turnId, 'running', { userMessageId: existing.user_message_id ?? undefined })
          return handleOf(run({ actor: a.actor, turnId: a.turnId, conversationId: existing.conversation_id, message: a.message, resumeUserMessageId: existing.user_message_id ?? undefined }))
        }
        return replayFromDb(existing)
      }
      if (a.conversationId !== undefined && !repo.getFor(a.conversationId, a.actor.id)) throw new AppError('not_found', 'Conversation not found', 404)
      const conversationId = a.conversationId ?? repo.create(a.actor.id).id
      const ts = clock.now().toISOString()
      db.run(
        `INSERT INTO turns (actor_id, turn_id, conversation_id, message_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'running', ?, ?)`,
        a.actor.id,
        a.turnId,
        conversationId,
        hash,
        ts,
        ts,
      )
      return handleOf(run({ actor: a.actor, turnId: a.turnId, conversationId, message: a.message }))
    },

    attach(a) {
      sweep()
      const r = row(a.actor.id, a.turnId)
      if (!r) throw new AppError('not_found', 'Turn not found', 404)
      const l = live.get(key(a.actor.id, a.turnId))
      if (l && (r.status === 'running' || l.events.some(isTerminal))) return handleOf(l)
      if (r.status === 'running') {
        setStatus(a.actor.id, a.turnId, 'interrupted', { errorCode: 'interrupted' })
        return replayFromDb({ ...r, status: 'interrupted' })
      }
      return replayFromDb(r)
    },

    status(a) {
      const r = row(a.actor.id, a.turnId)
      if (!r) throw new AppError('not_found', 'Turn not found', 404)
      const running = r.status === 'running' && !live.has(key(a.actor.id, a.turnId))
      const status: TurnStatus = running ? 'interrupted' : r.status
      return {
        turnId: r.turn_id,
        conversationId: r.conversation_id,
        status,
        userMessageId: r.user_message_id,
        assistantMessageId: r.assistant_message_id,
        ...(r.error_code || status === 'interrupted' ? { error: { code: r.error_code ?? 'interrupted', retryable: r.retryable === 1 } } : {}),
      }
    },

    acquire(actor) {
      const n = streams.get(actor.id) ?? 0
      if (n >= opts.maxStreamsPerActor) throw new AppError('too_many_streams', 'Too many open streams. Close another tab and try again.', 429)
      streams.set(actor.id, n + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        streams.set(actor.id, Math.max(0, (streams.get(actor.id) ?? 1) - 1))
      }
    },

    markInterruptedOnBoot() {
      return db.run("UPDATE turns SET status = 'interrupted', error_code = 'interrupted', updated_at = ? WHERE status = 'running'", clock.now().toISOString()).changes
    },
  }
}

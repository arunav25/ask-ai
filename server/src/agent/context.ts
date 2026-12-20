import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { untrusted, untrustedLabel } from './untrusted.js'
import { type ConversationContext, emptyContext } from './types.js'

export const MAX_CONTEXT_BYTES = 8 * 1024
const MAX_SEEN = 200
const MAX_OUTPUTS = 20

export interface ContextRepo {
  /** An empty context when none is stored. Reads only this conversation. */
  load(conversationId: string): ConversationContext
  /** Rejects a context that is too large. Writes only the row of its own conversation. */
  save(ctx: ConversationContext): void
}

/** Keeps the newest entries and caps sizes so the stored JSON stays small. */
export function capContext(ctx: ConversationContext): ConversationContext {
  const seenIds = [...new Set(ctx.seenIds)].slice(-MAX_SEEN)
  const keys = Object.keys(ctx.lastOutputs)
  const lastOutputs = Object.fromEntries(keys.slice(-MAX_OUTPUTS).map((k) => [k, ctx.lastOutputs[k] as { ids: string[]; count: number }]))
  // Exclusions and run tasks are never trimmed: dropping them would silently undo the user's choices.
  return { ...ctx, seenIds, lastOutputs }
}

export function createContextRepo(db: Db, clock: Clock): ContextRepo {
  return {
    load(conversationId) {
      const row = db.get<{ revision: number; data: string }>(
        'SELECT revision, data FROM conversation_context WHERE conversation_id = ?',
        conversationId,
      )
      if (!row) return emptyContext(conversationId)
      const data = JSON.parse(row.data) as Omit<ConversationContext, 'conversationId' | 'revision'>
      // The id always comes from the key, never from stored data.
      return { ...emptyContext(conversationId), ...data, conversationId, revision: row.revision }
    },
    save(ctx) {
      const { conversationId, revision, ...data } = capContext(ctx)
      const json = JSON.stringify(data)
      if (Buffer.byteLength(json) > MAX_CONTEXT_BYTES) throw new Error('conversation context too large')
      db.run(
        `INSERT INTO conversation_context (conversation_id, revision, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET revision = excluded.revision, data = excluded.data, updated_at = excluded.updated_at`,
        conversationId,
        revision,
        json,
        clock.now().toISOString(),
      )
    },
  }
}

/** Compact text for the planner. Ids and short labels only. */
export function summarizeContext(ctx: ConversationContext, confirmation?: { operation: string; count: number; examples: Array<{ id: string }> }): string {
  const lines: string[] = []
  const sel = Object.entries(ctx.selected)
  if (sel.length) lines.push(`selected: ${sel.map(([k, v]) => `${k}=${v}`).join(', ')}`)
  const f = Object.entries(ctx.filters)
  if (f.length) lines.push(`filters: ${f.map(([k, v]) => `${k}=${v}`).join(', ')}`)
  if (ctx.timeframe) lines.push(`timeframe: ${ctx.timeframe.from}..${ctx.timeframe.to}`)
  const outs = Object.entries(ctx.lastOutputs)
  if (outs.length) lines.push(`last results: ${outs.map(([k, v]) => `${k} -> ${v.count} item(s) ${v.ids.slice(0, 5).join(',')}`).join('; ')}`)
  if (ctx.pending) {
    lines.push(`pending question: ${untrusted(ctx.pending.question)}`)
    if (ctx.pending.known) lines.push(`known facts: ${untrusted(JSON.stringify(ctx.pending.known))}`)
    if (ctx.pending.options) lines.push(`options: ${ctx.pending.options.map((o) => untrustedLabel(o.id, o.label)).join('; ')}`)
  }
  if (confirmation) {
    const line = `pending confirmation: ${confirmation.operation}; ${confirmation.count} records; ids ${confirmation.examples.map((e) => e.id).join(',')}`
    lines.push(line.length > 300 ? line.slice(0, 300) : line)
  }
  return lines.length ? lines.join('\n') : '(empty)'
}

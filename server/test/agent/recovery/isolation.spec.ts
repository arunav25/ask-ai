import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '../../helpers.js'
import { type World, approve, bootWorld, contactIds, retry } from './world.js'
import type { Actor } from '../../../src/registry/types.js'
import { DEFAULT_ACTOR } from '../../../src/registry/context.js'

let w: World | undefined
afterEach(async () => {
  if (w) {
    await w.close()
    cleanup(w.t.dir)
  }
  w = undefined
})

describe('conversation isolation', () => {
  it('two concurrent conversations keep their own runs, and cross-use of ids is refused', async () => {
    w = await bootWorld()
    const all = contactIds(w)
    const a = await w.holdBatch(all.slice(0, 5), { owner: 'u-rep-ana' })
    const b = await w.holdBatch(all.slice(5, 10), { owner: 'u-rep-ben' })
    const [ra, rb] = await Promise.all([approve(w, a), approve(w, b)])
    expect(ra.body.run.counts.succeeded).toBe(5)
    expect(rb.body.run.counts.succeeded).toBe(5)
    // Each run lists only its own records.
    const targets = (r: typeof ra) => r.body.run.steps.flatMap((s: { targets: string[] }) => s.targets).sort()
    expect(targets(ra)).toEqual(all.slice(0, 5).map((id) => `M01:${id}`).sort())
    expect(targets(rb)).toEqual(all.slice(5, 10).map((id) => `M01:${id}`).sort())
    const ownerOf = (id: string) => w!.t.db.get<{ owner_id: string }>('SELECT owner_id FROM contacts WHERE id = ?', id)!.owner_id
    expect(all.slice(0, 5).map(ownerOf)).toEqual(Array(5).fill('u-rep-ana'))
    expect(all.slice(5, 10).map(ownerOf)).toEqual(Array(5).fill('u-rep-ben'))
    // Operation keys never cross conversations.
    const rows = w.t.db.all<{ conversation_id: string; confirmation_id: string }>('SELECT conversation_id, confirmation_id FROM agent_operations')
    expect(rows.every((r) => (r.confirmation_id === a.confirmationId ? r.conversation_id === a.conversationId : r.conversation_id === b.conversationId))).toBe(true)

    // Using A's confirmation from B's conversation is refused for every entry point.
    const cross = (path: string, body: object) => w!.post(`/api/confirmations/${a.confirmationId}/${path}`, { conversationId: b.conversationId, ...body })
    for (const [path, body] of [['approve', { token: a.token }], ['retry-failed', {}], ['resume', {}]] as const) {
      const r = await cross(path, body)
      expect([r.status, r.body.error.code]).toEqual([403, 'confirmation_forbidden'])
    }
    const status = await w.get(`/api/confirmations/${a.confirmationId}/run?conversationId=${b.conversationId}`)
    expect(status.status).toBe(403)
    // Cancelling B does not touch A.
    expect((await w.post(`/api/conversations/${b.conversationId}/cancel`)).body).toEqual({ cancelled: false })
  })

  it('another actor cannot retry, resume or read the run', async () => {
    const other: Actor = { ...DEFAULT_ACTOR, id: 'user-other' }
    let current: Actor = DEFAULT_ACTOR
    w = await bootWorld({ actorOf: () => current })
    const held = await w.holdBatch(contactIds(w).slice(0, 3))
    await approve(w, held)
    current = other
    expect((await retry(w, held)).status).toBe(403)
    expect((await w.post(`/api/confirmations/${held.confirmationId}/resume`, { conversationId: held.conversationId })).status).toBe(403)
    expect((await w.get(`/api/confirmations/${held.confirmationId}/run?conversationId=${held.conversationId}`)).status).toBe(403)
    expect((await w.post(`/api/conversations/${held.conversationId}/cancel`)).status).toBe(404)
  })
})

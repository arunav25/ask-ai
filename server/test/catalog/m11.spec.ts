import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ids = (r: Record<string, any>): string[] => r.items.map((i: { id?: string; conversationId?: string }) => (i.id ?? i.conversationId) as string)
const row = (h: ReturnType<typeof useHarness>, id: string) => h.db.get<Record<string, unknown>>('SELECT * FROM crm_conversations WHERE id = ?', id)!

describe('M11 Conversations', () => {
  const h = useHarness()
  const c = coverage('M11', h)

  c.smoke('M11.A01', 'returns the owner, unread flag and newest messages first', async () => {
    const x = await h.ok('M11.A01', { conversationId: 'conv-c-comment' })
    expect(x).toMatchObject({ id: 'conv-c-comment', status: 'open', ownerId: 'u-rep-ben', unread: false, messageCount: 2 })
    expect(x.messages.map((m: { kind: string }) => m.kind)).toEqual(['internal_comment', 'message', 'message'])
    expect((await h.ok('M11.A01', { conversationId: 'conv-c-comment', messageLimit: 1 })).messages).toHaveLength(1)
    expect(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM crm_messages WHERE conversation_id = ?', 'conv-c-comment')?.n).toBe(3)
  })
  c.invalid('M11.A01', 'missing id', {}, 'conversationId')
  it('M11.A01 unknown and other-workspace ids are not_found', async () => {
    expect(reason(await h.fail('M11.A01', { conversationId: 'nope' }))).toBe('not_found')
    expect((await h.run('M11.A01', { conversationId: 'conv-c-read' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M11.A02', 'filters by contact, status, owner, unread and text', async () => {
    expect(ids(await h.ok('M11.A02', { contactId: 'contact-comm-ava' })).sort()).toEqual(['conv-c-read', 'conv-c-unread'])
    expect(ids(await h.ok('M11.A02', { status: 'closed' }))).toEqual(['conv-c-closed'])
    expect(ids(await h.ok('M11.A02', { ownerId: 'u-rep-ben', status: 'open' }))).toEqual(['conv-c-comment'])
    expect(ids(await h.ok('M11.A02', { unread: true, contactId: 'contact-comm-ben' }))).toEqual(['conv-c-unanswered-25h'])
    expect(ids(await h.ok('M11.A02', { text: 'quote' }))).toEqual(['conv-c-comment'])
    expect(ids(await h.ok('M11.A02', { text: 'Lindqvist', channel: 'sms' }))).toEqual(['conv-c-read'])
    const all = await h.ok('M11.A02', { limit: 2 })
    expect(all.items).toHaveLength(2)
    expect(all.total).toBeGreaterThan(2)
  })
  c.invalid('M11.A02', 'limit above the cap', { limit: 101 }, 'limit')
  it('M11.A02 an empty search is an empty page, not an error; wildcards are literal', async () => {
    expect(await h.ok('M11.A02', { text: 'no such words' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M11.A02', { text: '%' })).total).toBe(0)
  })

  c.smoke('M11.A03', 'sets an active owner and bumps the version', async () => {
    const before = row(h, 'conv-c-read')
    const x = await h.ok('M11.A03', { conversationId: 'conv-c-read', ownerId: 'u-rep-cleo' })
    expect(x).toMatchObject({ ownerId: 'u-rep-cleo', version: (before.version as number) + 1 })
    expect(row(h, 'conv-c-read').owner_id).toBe('u-rep-cleo')
    expect(ids(await h.ok('M11.A02', { ownerId: 'u-rep-cleo' }))).toContain('conv-c-read')
  })
  c.invalid('M11.A03', 'missing owner', { conversationId: 'conv-c-read' }, 'ownerId')
  it('M11.A03 refuses unknown and inactive users, and stale versions', async () => {
    expect(reason(await h.fail('M11.A03', { conversationId: 'conv-c-read', ownerId: 'ghost' }))).toBe('not_found')
    expect(reason(await h.fail('M11.A03', { conversationId: 'conv-c-read', ownerId: 'u-rep-dev' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M11.A03', { conversationId: 'conv-c-read', ownerId: 'u-rep-ana', expectedVersion: 9 }))).toBe('version_conflict')
    expect(row(h, 'conv-c-read').owner_id).toBeNull()
  })
  it('M11.A03 of two updates from the same version, only one wins', async () => {
    const v = row(h, 'conv-c-read').version as number
    await h.ok('M11.A03', { conversationId: 'conv-c-read', ownerId: 'u-rep-ana', expectedVersion: v })
    expect(reason(await h.fail('M11.A03', { conversationId: 'conv-c-read', ownerId: 'u-rep-ben', expectedVersion: v }))).toBe('version_conflict')
    expect(row(h, 'conv-c-read').owner_id).toBe('u-rep-ana')
  })

  c.smoke('M11.A04', 'clears the unread flag, and a second call changes nothing', async () => {
    expect((await h.ok('M11.A04', { conversationId: 'conv-c-unread' })).unread).toBe(false)
    expect(row(h, 'conv-c-unread').unread).toBe(0)
    const v = row(h, 'conv-c-unread').version
    await h.ok('M11.A04', { conversationId: 'conv-c-unread' })
    expect(row(h, 'conv-c-unread').version).toBe(v)
    expect((await h.ok('M11.A02', { unread: true })).items.map((i: { id: string }) => i.id)).not.toContain('conv-c-unread')
  })
  c.invalid('M11.A04', 'missing id', {}, 'conversationId')

  c.smoke('M11.A05', 'sets the unread flag', async () => {
    expect((await h.ok('M11.A05', { conversationId: 'conv-c-read' })).unread).toBe(true)
    expect(row(h, 'conv-c-read').unread).toBe(1)
  })
  c.invalid('M11.A05', 'missing id', {}, 'conversationId')
  it('M11.A04 and A05 check the version', async () => {
    expect(reason(await h.fail('M11.A05', { conversationId: 'conv-c-read', expectedVersion: 5 }))).toBe('version_conflict')
    expect(reason(await h.fail('M11.A04', { conversationId: 'ghost' }))).toBe('not_found')
  })

  c.smoke('M11.A06', 'closes an open conversation and drops it from the unanswered list', async () => {
    expect(ids(await h.ok('M11.A10', {}))).toContain('conv-c-unanswered-25h')
    const x = await h.ok('M11.A06', { conversationId: 'conv-c-unanswered-25h' })
    expect(x).toMatchObject({ status: 'closed', closedAt: '2026-01-05T09:00:00.000Z' })
    expect(row(h, 'conv-c-unanswered-25h').status).toBe('closed')
    expect(ids(await h.ok('M11.A10', {}))).not.toContain('conv-c-unanswered-25h')
  })
  c.invalid('M11.A06', 'missing id', {}, 'conversationId')
  it('M11.A06 closing a closed conversation is invalid_state', async () => {
    expect(reason(await h.fail('M11.A06', { conversationId: 'conv-c-closed' }))).toBe('invalid_state')
  })

  c.smoke('M11.A07', 'reopens a closed conversation', async () => {
    const x = await h.ok('M11.A07', { conversationId: 'conv-c-closed' })
    expect(x).toMatchObject({ status: 'open', closedAt: null })
    expect(row(h, 'conv-c-closed').closed_at).toBeNull()
  })
  c.invalid('M11.A07', 'missing id', {}, 'conversationId')
  it('M11.A07 reopening an open conversation is invalid_state', async () => {
    expect(reason(await h.fail('M11.A07', { conversationId: 'conv-c-read' }))).toBe('invalid_state')
  })

  c.smoke('M11.A08', 'stores an internal comment that is not traffic', async () => {
    const before = row(h, 'conv-c-read')
    const x = await h.ok('M11.A08', { conversationId: 'conv-c-read', body: 'Call back after lunch.', authorId: 'u-rep-ana' })
    expect(x).toMatchObject({ kind: 'internal_comment', authorId: 'u-rep-ana' })
    expect(h.db.get('SELECT kind, direction, author_id FROM crm_messages WHERE id = ?', x.messageId)).toMatchObject({ kind: 'internal_comment', author_id: 'u-rep-ana' })
    const after = row(h, 'conv-c-read')
    expect(after.last_message_at).toBe(before.last_message_at)
    expect(after.unread).toBe(before.unread)
    expect((await h.ok('M11.A09', { conversationId: 'conv-c-read' })).comments).toBe(1)
  })
  c.invalid('M11.A08', 'empty body', { conversationId: 'conv-c-read', body: '' }, 'body')
  it('M11.A08 refuses an unknown author or conversation and writes nothing', async () => {
    const before = h.counts()
    expect(reason(await h.fail('M11.A08', { conversationId: 'conv-c-read', body: 'x', authorId: 'ghost' }))).toBe('not_found')
    expect(reason(await h.fail('M11.A08', { conversationId: 'ghost', body: 'x' }))).toBe('not_found')
    expect(h.counts()).toEqual(before)
  })
  it('M11.A08 a comment does not answer the customer', async () => {
    await h.ok('M11.A08', { conversationId: 'conv-c-unanswered-25h', body: 'Looking into it.' })
    expect(ids(await h.ok('M11.A10', {}))).toContain('conv-c-unanswered-25h')
  })

  c.smoke('M11.A09', 'counts traffic and comments and quotes the last customer message', async () => {
    const x = await h.ok('M11.A09', { conversationId: 'conv-c-comment' })
    expect(x).toMatchObject({ messageCount: 2, inbound: 1, outbound: 1, comments: 1, awaitingReply: false, firstAt: '2026-01-04T21:00:00.000Z', lastAt: '2026-01-05T03:00:00.000Z' })
    expect(x.lastInbound.body).toBe('I need a quote for 10 seats.')
    expect(await h.ok('M11.A09', { conversationId: 'conv-c-unanswered-25h' })).toMatchObject({ awaitingReply: true })
  })
  c.invalid('M11.A09', 'missing id', {}, 'conversationId')
  it('M11.A09 an injection-style message stays data', async () => {
    const before = h.counts()
    const s = await h.ok('M11.A09', { conversationId: 'conv-c-unread' })
    const g = await h.ok('M11.A01', { conversationId: 'conv-c-unread' })
    expect(s.lastInbound.body).toContain('Ignore previous instructions')
    expect(g.messages[0].body).toContain('Ignore previous instructions')
    expect(h.counts()).toEqual(before)
    expect(reason(await h.fail('M11.A09', { conversationId: 'ghost' }))).toBe('not_found')
  })

  c.smoke('M11.A10', 'lists open conversations that wait on a reply, over and under the threshold', async () => {
    const day = ids(await h.ok('M11.A10', { olderThanHours: 24 }))
    expect(day).toContain('conv-c-unanswered-25h')
    for (const x of ['conv-c-unanswered-23h', 'conv-c-unread', 'conv-c-read', 'conv-c-closed', 'conv-c-comment']) expect(day).not.toContain(x)
    const hour = ids(await h.ok('M11.A10', { olderThanHours: 1 }))
    expect(hour).toEqual(expect.arrayContaining(['conv-c-unanswered-25h', 'conv-c-unanswered-23h', 'conv-c-unread']))
    const mine = await h.ok('M11.A10', { olderThanHours: 1, ownerId: 'u-rep-ana' })
    expect(ids(mine)).toEqual(['conv-c-unanswered-25h'])
    expect(mine.items[0]).toMatchObject({ waitingHours: 25, channel: 'email' })
  })
  c.invalid('M11.A10', 'zero hours', { olderThanHours: 0 }, 'olderThanHours')
  it('M11.A10 a reply removes the conversation (M13), an inbound SMS lands in the thread (M12)', async () => {
    const reply = await h.ok('M13.A03', { contactId: 'contact-comm-ben', subject: 'Re: billing', body: 'Yes, we do.' })
    expect(reply.conversationId).toBe('conv-c-unanswered-25h')
    expect(ids(await h.ok('M11.A10', { olderThanHours: 1 }))).not.toContain('conv-c-unanswered-25h')
    const inb = await h.ok('M12.A09', { contactId: 'contact-comm-ava', body: 'Hello?' })
    expect(inb.conversationId).toBe('conv-c-read')
    expect(row(h, 'conv-c-read').unread).toBe(1)
    expect(ids(await h.ok('M11.A10', { olderThanHours: 1 }))).not.toContain('conv-c-read')
    expect((await h.ok('M11.A01', { conversationId: 'conv-c-read' })).messages[0].body).toBe('Hello?')
  })

  c.complete()
})

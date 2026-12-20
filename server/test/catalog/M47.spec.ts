import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, OTHER_WS, expectPath, expectReason, harness } from './support.js'

let h: Harness
beforeEach(async () => {
  h = await harness()
})

describe('M47 support tickets: smoke', () => {
  it('A01 creates a ticket linked to a contact and audits it', async () => {
    const out = await h.ok('M47.A01', { subject: 'Printer on fire', description: 'It smokes.', requesterContactId: 'contact-sarah-chen', priority: 'high' })
    expect(out).toMatchObject({ number: 'TCK-0015', status: 'open', priority: 'high', deduplicated: false, requesterEmail: 'sarah.chen@acme.example.com' })
    expect(h.row('SELECT contact_id, status FROM tickets WHERE id = ?', out.id)).toEqual({ contact_id: 'contact-sarah-chen', status: 'open' })
    expect(h.count("SELECT COUNT(*) AS n FROM audit_events WHERE entity_id = ? AND action_id = 'M47.A01'", out.id)).toBe(1)
  })
  it('A01 returns the first ticket for a repeated idempotency key', async () => {
    const input = { subject: 'Once', description: 'Only once.', requesterEmail: 'a@example.com', idempotencyKey: 'k1' }
    const a = await h.ok('M47.A01', input)
    const b = await h.ok('M47.A01', input)
    expect(b).toMatchObject({ id: a.id, deduplicated: true })
    expect(h.count("SELECT COUNT(*) AS n FROM tickets WHERE idempotency_key = 'k1'")).toBe(1)
    expectReason(await h.err('M47.A01', { ...input, subject: 'Different' }), 'idempotency_mismatch')
  })
  it('A02 reads a ticket with note and reply counts', async () => {
    const out = await h.ok('M47.A02', { ticketId: 'tk-003' })
    expect(out).toMatchObject({ number: 'TCK-0003', status: 'pending', noteCount: 1, replyCount: 1, ownerId: 'u-support-hal' })
  })
  it('A03 searches by filter, text and page, and returns an empty result', async () => {
    const open = await h.ok('M47.A03', { status: 'open' })
    expect(open.total).toBe(h.count("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND status = 'open'"))
    expect(open.total).toBe(5)
    const text = await h.ok('M47.A03', { q: 'invoice' })
    expect(text.items.map((i: { id: string }) => i.id)).toEqual(['tk-002'])
    const byContact = await h.ok('M47.A03', { contactId: 'contact-sarah-chen' })
    expect(byContact.total).toBe(h.count("SELECT COUNT(*) AS n FROM tickets WHERE contact_id = 'contact-sarah-chen'"))
    const page = await h.ok('M47.A03', { limit: 2, offset: 2 })
    expect(page.items).toHaveLength(2)
    expect(page.total).toBe(14)
    expect(await h.ok('M47.A03', { q: 'no such text' })).toEqual({ items: [], total: 0 })
    expect((await h.ok('M47.A03', { q: '%' })).total).toBe(0)
  })
  it('A04 assigns an owner and checks it by an independent read', async () => {
    const out = await h.ok('M47.A04', { ticketId: 'tk-001', ownerId: 'u-support-ida', expectedVersion: 1 })
    expect(out.ownerId).toBe('u-support-ida')
    expect(h.row('SELECT owner_id, version FROM tickets WHERE id = ?', 'tk-001')).toEqual({ owner_id: 'u-support-ida', version: 2 })
    expectReason(await h.err('M47.A04', { ticketId: 'tk-001', ownerId: 'u-rep-dev', expectedVersion: 2 }), 'invalid_state')
    expectReason(await h.err('M47.A04', { ticketId: 'tk-001', ownerId: 'u-nobody', expectedVersion: 2 }), 'not_found')
  })
  it('A05 sets the priority and the SLA follows it', async () => {
    const before = await h.ok('M47.A10', { ticketId: 'tk-001' })
    await h.ok('M47.A05', { ticketId: 'tk-001', priority: 'urgent', expectedVersion: 1 })
    expect(h.row('SELECT priority FROM tickets WHERE id = ?', 'tk-001')).toEqual({ priority: 'urgent' })
    const after = await h.ok('M47.A10', { ticketId: 'tk-001' })
    expect(Date.parse(after.resolution.dueAt)).toBeLessThan(Date.parse(before.resolution.dueAt))
  })
  it('A06 follows the transition table', async () => {
    const resolved = await h.ok('M47.A06', { ticketId: 'tk-001', status: 'resolved', expectedVersion: 1 })
    expect(resolved.resolvedAt).toBe('2026-01-05T09:00:00.000Z')
    await h.ok('M47.A06', { ticketId: 'tk-001', status: 'closed', expectedVersion: 2 })
    expect(h.row('SELECT status FROM tickets WHERE id = ?', 'tk-001')).toEqual({ status: 'closed' })
    const bad = await h.err('M47.A06', { ticketId: 'tk-001', status: 'open', expectedVersion: 3 })
    expectReason(bad, 'invalid_transition')
    expect(h.registry.get('M47.A06')).toBeTruthy()
    const reopen = await h.ok('M47.A06', { ticketId: 'tk-005', status: 'open', expectedVersion: 1 })
    expect(reopen.resolvedAt).toBeNull()
  })
  it('A07 adds an internal note', async () => {
    const out = await h.ok('M47.A07', { ticketId: 'tk-001', body: 'Looked at the logs.' })
    expect(h.row('SELECT body, ticket_id FROM ticket_notes WHERE id = ?', out.id)).toEqual({ body: 'Looked at the logs.', ticket_id: 'tk-001' })
    expect(h.count("SELECT COUNT(*) AS n FROM ticket_replies WHERE ticket_id = 'tk-001'")).toBe(0)
  })
  it('A08 stores a simulated reply to the contact email and sends nothing', async () => {
    const emails = h.count('SELECT COUNT(*) AS n FROM emails')
    const out = await h.ok('M47.A08', { ticketId: 'tk-001', body: 'Please try again.' })
    expect(out).toMatchObject({ toEmail: 'sarah.chen@acme.example.com', status: 'simulated', deduplicated: false })
    expect(h.row('SELECT status, to_email FROM ticket_replies WHERE id = ?', out.id)).toEqual({ status: 'simulated', to_email: 'sarah.chen@acme.example.com' })
    expect(h.row('SELECT first_response_at AS f FROM tickets WHERE id = ?', 'tk-001')).toEqual({ f: '2026-01-05T09:00:00.000Z' })
    expect(h.count('SELECT COUNT(*) AS n FROM emails')).toBe(emails)
    const again = await h.ok('M47.A08', { ticketId: 'tk-001', body: 'Retry key', idempotencyKey: 'r1' })
    expect((await h.ok('M47.A08', { ticketId: 'tk-001', body: 'Retry key', idempotencyKey: 'r1' })).id).toBe(again.id)
    expect(h.count("SELECT COUNT(*) AS n FROM ticket_replies WHERE idempotency_key = 'r1'")).toBe(1)
  })
  it('A08 refuses when the requester has no email, and for a closed ticket', async () => {
    expectReason(await h.err('M47.A08', { ticketId: 'tk-007', body: 'Hello' }), 'no_requester_email')
    expect(h.count("SELECT COUNT(*) AS n FROM ticket_replies WHERE ticket_id = 'tk-007'")).toBe(0)
    expectReason(await h.err('M47.A08', { ticketId: 'tk-006', body: 'Hello' }), 'invalid_state')
  })
  it('A09 links a ticket to a contact', async () => {
    const out = await h.ok('M47.A09', { ticketId: 'tk-004', contactId: 'contact-sarah-okafor', expectedVersion: 1 })
    expect(out.contactId).toBe('contact-sarah-okafor')
    expect(out.requesterEmail).toBe('walkin.caller@example.com')
    expect(h.row('SELECT contact_id FROM tickets WHERE id = ?', 'tk-004')).toEqual({ contact_id: 'contact-sarah-okafor' })
    expectReason(await h.err('M47.A09', { ticketId: 'tk-004', contactId: 'contact-nope', expectedVersion: 2 }), 'not_found')
  })
  it('A10 reports SLA state at the exact boundaries', async () => {
    const state = async (id: string) => (await h.ok('M47.A10', { ticketId: id })).overall
    expect(await state('tk-sla-atrisk')).toBe('at_risk')
    expect(await state('tk-sla-breached')).toBe('breached')
    expect(await state('tk-sla-ontrack')).toBe('on_track')
    expect(await state('tk-005')).toBe('met')
    const b = await h.ok('M47.A10', { ticketId: 'tk-sla-breached' })
    expect(b.firstResponse.dueAt).toBe('2026-01-05T06:00:00.000Z')
    expect(b.resolution.state).toBe('breached')
  })
})

describe('M47 support tickets: invalid input and errors', () => {
  const bad: Array<[string, unknown, string]> = [
    ['M47.A01', { subject: '', description: 'd', requesterEmail: 'a@example.com' }, 'subject'],
    ['M47.A02', {}, 'ticketId'],
    ['M47.A03', { status: 'nope' }, 'status'],
    ['M47.A04', { ticketId: 'tk-001', ownerId: 'u-support-ida' }, 'expectedVersion'],
    ['M47.A05', { ticketId: 'tk-001', priority: 'critical', expectedVersion: 1 }, 'priority'],
    ['M47.A06', { ticketId: 'tk-001', status: 'done', expectedVersion: 1 }, 'status'],
    ['M47.A07', { ticketId: 'tk-001', body: '   ' }, 'body'],
    ['M47.A08', { ticketId: 'tk-001', body: 'x'.repeat(4001) }, 'body'],
    ['M47.A09', { ticketId: 'tk-001', expectedVersion: 1 }, 'contactId'],
    ['M47.A10', { ticketId: 5 }, 'ticketId'],
  ]
  it.each(bad)('%s rejects bad input with a field path', async (id, input, path) => {
    expectPath(await h.err(id, input), path)
  })
  it.each(['M47.A02', 'M47.A10'])('%s gives not-found for an unknown ticket', async (id) => {
    expectReason(await h.err(id, { ticketId: 'tk-missing' }), 'not_found')
  })
  it('a stale version gives a version conflict with both versions', async () => {
    await h.ok('M47.A05', { ticketId: 'tk-001', priority: 'low', expectedVersion: 1 })
    const f = await h.err('M47.A05', { ticketId: 'tk-001', priority: 'high', expectedVersion: 1 })
    expectReason(f, 'version_conflict')
    expect(h.row('SELECT priority FROM tickets WHERE id = ?', 'tk-001')).toEqual({ priority: 'low' })
  })
  it('requires a requester', async () => {
    expectReason(await h.err('M47.A01', { subject: 's', description: 'd' }), 'invalid_field')
    expectReason(await h.err('M47.A01', { subject: 's', description: 'd', requesterContactId: 'contact-nope' }), 'not_found')
  })
  it('does not see tickets of another workspace, and the other workspace does not see default tickets', async () => {
    expectReason(await h.err('M47.A02', { ticketId: 'tk-other-1' }), 'not_found')
    expect((await h.ok('M47.A03', {})).total).toBe(14)
    expect((await h.ok('M47.A02', { ticketId: 'tk-other-1' }, { workspace: OTHER_WS })).subject).toBe('Other workspace ticket')
    expectReason(await h.err('M47.A02', { ticketId: 'tk-001' }, { workspace: OTHER_WS }), 'not_found')
    expect((await h.ok('M47.A03', {}, { workspace: OTHER_WS })).total).toBe(1)
  })
  it('a retried request id does not write twice', async () => {
    const input = { subject: 's', description: 'd', requesterEmail: 'a@example.com' }
    await h.ok('M47.A01', input, { requestId: 'same' })
    expectReason(await h.err('M47.A01', input, { requestId: 'same' }), 'duplicate')
    expect(h.count("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default'")).toBe(15)
  })
  it('a user without the permission is refused and nothing is written', async () => {
    const f = await h.err('M47.A07', { ticketId: 'tk-001', body: 'x' }, { actor: { id: 'u-nobody', role: 'rep', kind: 'user' } })
    expectReason(f, 'forbidden')
    expect(h.count('SELECT COUNT(*) AS n FROM ticket_notes')).toBe(1)
  })
})

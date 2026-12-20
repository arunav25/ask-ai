import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

const NOW = '2026-01-05T09:00:00.000Z'

describe('M12 SMS', () => {
  const h = useHarness()
  const c = coverage('M12', h)
  const sms = (id: string) => h.db.get<Record<string, unknown>>('SELECT * FROM sms_messages WHERE id = ?', id)!
  const n = (table: string, where = '1=1') => h.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)!.n
  const prefs = (contactId: string) => JSON.parse(h.db.get<{ p: string }>('SELECT communication_preferences AS p FROM contacts WHERE id = ?', contactId)!.p)

  c.smoke('M12.A01', 'stores a draft from a template and never sends or touches the timeline', async () => {
    const msgs = n('crm_messages')
    const x = await h.ok('M12.A01', { contactId: 'contact-comm-ava', templateId: 'tpl-c-sms-vars', variables: { 'appointment.date': '2026-02-01' } })
    expect(x).toMatchObject({ status: 'draft', sentAt: null, direction: 'outbound', address: '+1-555-0191', templateId: 'tpl-c-sms-vars', encoding: 'gsm7', segments: 1 })
    expect(x.body).toBe('Hi Ava, your appointment is on 2026-02-01. Reply STOP to opt out.')
    expect(sms(x.id)).toMatchObject({ status: 'draft', sent_at: null })
    expect(n('crm_messages')).toBe(msgs)
    expect(n('sms_messages', "status IN ('sent','received') AND id NOT LIKE 'sms-c-%'")).toBe(0)
    expect((await h.ok('M12.A06', { smsId: x.id })).body).toBe(x.body)
  })
  c.invalid('M12.A01', 'neither body nor template', { contactId: 'contact-comm-ava' }, 'body')
  it('M12.A01 refuses opted-out and unreachable contacts, missing variables and wrong templates', async () => {
    const before = h.counts()
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-optout-sms', body: 'hi' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-nophone', body: 'hi' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M12.A01', { contactId: 'ghost', body: 'hi' }))).toBe('not_found')
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-ava', templateId: 'ghost' }))).toBe('not_found')
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-ava', templateId: 'tpl-welcome' }))).toBe('validation_failed')
    const missing = await h.run('M12.A01', { contactId: 'contact-comm-ava', templateId: 'tpl-c-sms-vars' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.message).toContain('appointment.date')
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-ava', body: 'hi', conversationId: 'conv-c-unread' }))).toBe('validation_failed')
    expect(h.counts()).toEqual(before)
  })
  it('M12.A01 refuses an archived template', async () => {
    h.db.run("UPDATE message_templates SET archived_at = '2026-01-01T00:00:00.000Z' WHERE id = 'tpl-followup-sms'")
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-ava', templateId: 'tpl-followup-sms' }))).toBe('precondition_failed')
  })

  c.smoke('M12.A02', 'counts segments at the GSM-7 and UCS-2 boundaries without storing', async () => {
    const before = h.counts()
    const seg = (body: string) => h.ok('M12.A02', { body })
    expect(await seg('a'.repeat(160))).toMatchObject({ encoding: 'gsm7', segments: 1, perSegment: 160, charsLeft: 0 })
    expect(await seg('a'.repeat(161))).toMatchObject({ segments: 2, perSegment: 153, charsLeft: 145 })
    expect(await seg('a'.repeat(307))).toMatchObject({ segments: 3 })
    expect(await seg('你'.repeat(70))).toMatchObject({ encoding: 'ucs2', segments: 1, perSegment: 70 })
    expect(await seg('你'.repeat(71))).toMatchObject({ segments: 2, perSegment: 67 })
    expect(await seg('😀')).toMatchObject({ encoding: 'ucs2', length: 2 })
    expect(await seg('{x}')).toMatchObject({ encoding: 'gsm7', length: 5 })
    expect(h.counts()).toEqual(before)
  })
  c.invalid('M12.A02', 'empty body', { body: '' }, 'body')

  c.smoke('M12.A03', 'sends a draft, records it in the conversation and reads back as sent', async () => {
    const msgs = n('crm_messages', "conversation_id = 'conv-c-read'")
    const x = await h.ok('M12.A03', { smsId: 'sms-c-draft' })
    expect(x).toMatchObject({ status: 'sent', sentAt: NOW, conversationId: 'conv-c-read' })
    expect(sms('sms-c-draft')).toMatchObject({ status: 'sent', sent_at: NOW, version: 2 })
    expect(n('crm_messages', "conversation_id = 'conv-c-read'")).toBe(msgs + 1)
    const conv = await h.ok('M11.A01', { conversationId: 'conv-c-read' })
    expect(conv.messages[0]).toMatchObject({ direction: 'outbound', body: 'Hi Ava, can we book a call this week?' })
    expect(conv.lastMessageAt).toBe(NOW)
    expect((await h.ok('M12.A07', { contactId: 'contact-comm-ava', status: 'sent' })).items.map((i: { id: string }) => i.id)).toContain('sms-c-draft')
  })
  c.invalid('M12.A03', 'no target', {}, 'smsId')
  it('M12.A03 sends inline, once only, and rejects non-drafts, stale versions and opted-out contacts', async () => {
    const x = await h.ok('M12.A03', { contactId: 'contact-comm-ben', body: 'Inline hello' })
    expect(x).toMatchObject({ status: 'sent', conversationId: expect.any(String) })
    expect(reason(await h.fail('M12.A03', { smsId: x.id }))).toBe('invalid_state')
    expect(n('sms_messages', "body = 'Inline hello'")).toBe(1)
    expect(reason(await h.fail('M12.A03', { smsId: 'sms-c-sent' }))).toBe('invalid_state')
    expect(reason(await h.fail('M12.A03', { smsId: 'sms-c-inbound' }))).toBe('invalid_state')
    expect(reason(await h.fail('M12.A03', { smsId: 'sms-c-draft', expectedVersion: 4 }))).toBe('version_conflict')
    expect(reason(await h.fail('M12.A03', { smsId: 'ghost' }))).toBe('not_found')
    const before = h.counts()
    expect(reason(await h.fail('M12.A03', { contactId: 'contact-comm-optout-sms', body: 'hi' }))).toBe('precondition_failed')
    expect(h.counts()).toEqual(before)
    expect(sms('sms-c-draft').status).toBe('draft')
  })
  it('M12.A03 a rejected number ends as failed and adds no timeline message', async () => {
    const msgs = n('crm_messages')
    const x = await h.ok('M12.A03', { contactId: 'contact-comm-bounce', body: 'Hello again' })
    expect(x).toMatchObject({ status: 'failed', sentAt: null, failedReason: 'carrier_rejected' })
    expect(n('crm_messages')).toBe(msgs)
    expect(await h.ok('M12.A08', { smsId: x.id })).toMatchObject({ state: 'failed', reason: 'carrier_rejected' })
  })
  it('M12.A03 sends a scheduled message now and an opt-out made after drafting blocks it', async () => {
    expect((await h.ok('M12.A03', { smsId: 'sms-c-scheduled' })).status).toBe('sent')
    const d = await h.ok('M12.A01', { contactId: 'contact-comm-ben', body: 'Draft before opt-out' })
    await h.ok('M12.A10', { contactId: 'contact-comm-ben' })
    expect(reason(await h.fail('M12.A03', { smsId: d.id }))).toBe('precondition_failed')
    expect(sms(d.id).status).toBe('draft')
  })

  c.smoke('M12.A04', 'schedules a draft for a future time', async () => {
    const x = await h.ok('M12.A04', { smsId: 'sms-c-draft', sendAt: '2026-01-06T10:00:00.000Z' })
    expect(x).toMatchObject({ status: 'scheduled', scheduledAt: '2026-01-06T10:00:00.000Z', sentAt: null })
    expect(sms('sms-c-draft')).toMatchObject({ status: 'scheduled', scheduled_at: '2026-01-06T10:00:00.000Z' })
    expect((await h.ok('M12.A08', { smsId: 'sms-c-draft' })).state).toBe('scheduled')
  })
  c.invalid('M12.A04', 'sendAt is not an instant', { smsId: 'sms-c-draft', sendAt: 'tomorrow' }, 'sendAt')
  it('M12.A04 rejects past times, non-drafts and unknown ids', async () => {
    expect(reason(await h.fail('M12.A04', { smsId: 'sms-c-draft', sendAt: NOW }))).toBe('precondition_failed')
    expect(reason(await h.fail('M12.A04', { smsId: 'sms-c-draft', sendAt: '2025-12-01T00:00:00.000Z' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M12.A04', { smsId: 'sms-c-sent', sendAt: '2026-02-01T00:00:00.000Z' }))).toBe('invalid_state')
    expect(reason(await h.fail('M12.A04', { smsId: 'ghost', sendAt: '2026-02-01T00:00:00.000Z' }))).toBe('not_found')
    expect(sms('sms-c-draft').status).toBe('draft')
  })

  c.smoke('M12.A05', 'cancels a scheduled message and it stays unsent', async () => {
    const x = await h.ok('M12.A05', { smsId: 'sms-c-scheduled' })
    expect(x).toMatchObject({ status: 'cancelled', sentAt: null })
    expect(sms('sms-c-scheduled')).toMatchObject({ status: 'cancelled', sent_at: null })
    expect(reason(await h.fail('M12.A05', { smsId: 'sms-c-scheduled' }))).toBe('invalid_state')
  })
  c.invalid('M12.A05', 'missing id', {}, 'smsId')
  it('M12.A05 only scheduled messages can be cancelled, and versions are checked', async () => {
    expect(reason(await h.fail('M12.A05', { smsId: 'sms-c-draft' }))).toBe('invalid_state')
    expect(reason(await h.fail('M12.A05', { smsId: 'sms-c-sent' }))).toBe('invalid_state')
    expect(reason(await h.fail('M12.A05', { smsId: 'sms-c-scheduled', expectedVersion: 3 }))).toBe('version_conflict')
  })

  c.smoke('M12.A06', 'returns one record', async () => {
    expect(await h.ok('M12.A06', { smsId: 'sms-c-multipart' })).toMatchObject({ id: 'sms-c-multipart', status: 'draft', segments: 2, encoding: 'gsm7', address: '+1-555-0192' })
    expect(await h.ok('M12.A06', { smsId: 'sms-c-ucs2' })).toMatchObject({ encoding: 'ucs2', segments: 1 })
  })
  c.invalid('M12.A06', 'missing id', {}, 'smsId')
  it('M12.A06 unknown and other-workspace ids are not_found', async () => {
    expect(reason(await h.fail('M12.A06', { smsId: 'ghost' }))).toBe('not_found')
    expect((await h.run('M12.A06', { smsId: 'sms-c-sent' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M12.A07', 'filters by contact, status, direction, text and time', async () => {
    const ids = async (i: object) => (await h.ok('M12.A07', i)).items.map((x: { id: string }) => x.id)
    expect(await ids({ status: 'scheduled' })).toEqual(['sms-c-scheduled'])
    expect(await ids({ direction: 'inbound' })).toEqual(['sms-c-inbound'])
    expect((await ids({ contactId: 'contact-comm-ben' })).sort()).toEqual(['sms-c-cancelled', 'sms-c-delivered', 'sms-c-multipart', 'sms-c-ucs2'])
    expect(await ids({ text: 'shipped' })).toEqual(['sms-c-delivered'])
    expect(await ids({ status: 'sent', from: '2026-01-05T00:00:00.000Z' })).toEqual(['sms-c-sent'])
    expect(await h.ok('M12.A07', { text: 'zzz-none' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M12.A07', { limit: 3 })).items).toHaveLength(3)
  })
  c.invalid('M12.A07', 'unknown status', { status: 'lost' }, 'status')

  c.smoke('M12.A08', 'derives queued and delivered from the send time and writes nothing', async () => {
    const before = h.counts()
    const version = sms('sms-c-sent').version
    expect(await h.ok('M12.A08', { smsId: 'sms-c-sent' })).toMatchObject({ status: 'sent', state: 'delivered', at: '2026-01-05T06:01:00.000Z' })
    expect(await h.ok('M12.A08', { smsId: 'sms-c-failed' })).toMatchObject({ state: 'failed', reason: 'carrier_rejected' })
    expect(await h.ok('M12.A08', { smsId: 'sms-c-cancelled' })).toMatchObject({ state: 'cancelled' })
    expect(await h.ok('M12.A08', { smsId: 'sms-c-draft' })).toMatchObject({ state: 'draft' })
    expect(await h.ok('M12.A08', { smsId: 'sms-c-inbound' })).toMatchObject({ state: 'received' })
    expect(h.counts()).toEqual(before)
    expect(sms('sms-c-sent').version).toBe(version)
    const fresh = await h.ok('M12.A03', { smsId: 'sms-c-draft' })
    expect((await h.ok('M12.A08', { smsId: fresh.id })).state).toBe('queued')
  })
  c.invalid('M12.A08', 'missing id', {}, 'smsId')
  it('M12.A08 unknown ids are not_found', async () => {
    expect(reason(await h.fail('M12.A08', { smsId: 'ghost' }))).toBe('not_found')
  })

  c.smoke('M12.A09', 'records an inbound SMS in the open conversation and marks it unread', async () => {
    const x = await h.ok('M12.A09', { contactId: 'contact-comm-ava', body: 'See you then' })
    expect(x).toMatchObject({ conversationId: 'conv-c-read', optedOut: false })
    expect(sms(x.smsId)).toMatchObject({ direction: 'inbound', status: 'received', sent_at: NOW, address: '+1-555-0191' })
    expect(h.db.get('SELECT unread, last_message_at FROM crm_conversations WHERE id = ?', 'conv-c-read')).toMatchObject({ unread: 1, last_message_at: NOW })
    const fresh = await h.ok('M12.A09', { contactId: 'contact-comm-optout-email', body: 'Hi there' })
    expect(h.db.get('SELECT channel, status, contact_id FROM crm_conversations WHERE id = ?', fresh.conversationId)).toMatchObject({ channel: 'sms', status: 'open', contact_id: 'contact-comm-optout-email' })
  })
  c.invalid('M12.A09', 'missing body', { contactId: 'contact-comm-ava' }, 'body')
  it('M12.A09 a STOP message records the opt-out and blocks later sends', async () => {
    const x = await h.ok('M12.A09', { contactId: 'contact-comm-ben', body: ' stop ' })
    expect(x.optedOut).toBe(true)
    expect(prefs('contact-comm-ben')).toMatchObject({ sms: false })
    expect(n('comm_opt_outs', "contact_id = 'contact-comm-ben' AND channel = 'sms'")).toBe(1)
    expect(reason(await h.fail('M12.A03', { contactId: 'contact-comm-ben', body: 'hi' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M12.A09', { contactId: 'ghost', body: 'x' }))).toBe('not_found')
  })

  c.smoke('M12.A10', 'records an opt-out once and later drafts are refused', async () => {
    const x = await h.ok('M12.A10', { contactId: 'contact-comm-ava', source: 'phone_call' })
    expect(x).toMatchObject({ channel: 'sms', alreadyOptedOut: false, optedOutAt: NOW })
    expect(prefs('contact-comm-ava')).toMatchObject({ sms: false })
    expect(h.db.get('SELECT source FROM comm_opt_outs WHERE contact_id = ? AND channel = ?', 'contact-comm-ava', 'sms')).toMatchObject({ source: 'phone_call' })
    const version = h.db.get<{ v: number }>('SELECT version AS v FROM contacts WHERE id = ?', 'contact-comm-ava')!.v
    expect((await h.ok('M12.A10', { contactId: 'contact-comm-ava' })).alreadyOptedOut).toBe(true)
    expect(h.db.get<{ v: number }>('SELECT version AS v FROM contacts WHERE id = ?', 'contact-comm-ava')!.v).toBe(version)
    expect(n('comm_opt_outs', "contact_id = 'contact-comm-ava'")).toBe(1)
    expect(reason(await h.fail('M12.A01', { contactId: 'contact-comm-ava', body: 'hi' }))).toBe('precondition_failed')
  })
  c.invalid('M12.A10', 'missing contact', {}, 'contactId')
  it('M12.A10 seeded opt-outs are already recorded, an M01 opt-in lifts the block, unknown contacts are not_found', async () => {
    expect(await h.ok('M12.A10', { contactId: 'contact-comm-optout-sms' })).toMatchObject({ alreadyOptedOut: true, optedOutAt: '2025-12-26T09:00:00.000Z' })
    const v = h.db.get<{ v: number }>('SELECT version AS v FROM contacts WHERE id = ?', 'contact-comm-optout-sms')!.v
    await h.ok('M01.A08', { id: 'contact-comm-optout-sms', expectedVersion: v, sms: true })
    expect((await h.ok('M12.A01', { contactId: 'contact-comm-optout-sms', body: 'Welcome back' })).status).toBe('draft')
    expect(reason(await h.fail('M12.A10', { contactId: 'ghost' }))).toBe('not_found')
  })

  c.complete()
})

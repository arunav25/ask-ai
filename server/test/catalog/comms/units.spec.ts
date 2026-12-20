import { describe, expect, it } from 'vitest'
import { DELIVERY_DELAY_MS, deliveryView, simulateSend } from '../../../src/catalog/_comms/delivery.js'
import { extractVars, nest, render, renderStrict } from '../../../src/catalog/_comms/render.js'
import { segmentSms } from '../../../src/catalog/_comms/sms.js'
import { summarize } from '../../../src/catalog/_comms/conversation.js'
import type { CrmMessage } from '../../../src/domain/types.js'

describe('template renderer', () => {
  it('reads nested paths and reports missing variables by name, leaving them visible', () => {
    const r = render('Hi {{ customer.firstName }}, {{invoice.number}} {{gone}} {{gone}}', nest({ 'customer.firstName': 'Ana', 'invoice.number': 'INV-1' }))
    expect(r).toEqual({ text: 'Hi Ana, INV-1 {{gone}} {{gone}}', used: ['customer.firstName', 'invoice.number', 'gone'], missing: ['gone'] })
  })
  it('blanks only optional variables', () => {
    expect(render('a{{x}}b', {}, new Set(['x']))).toMatchObject({ text: 'ab', missing: [] })
  })
  it('renderStrict throws a validation error that names the variables', () => {
    expect(() => renderStrict('{{a}} {{b.c}}', nest({ a: '1' }))).toThrow(/b\.c/)
  })
  it('does not walk prototypes and rejects unsafe names', () => {
    expect(render('{{constructor.name}} {{__proto__}} {{toString}}', {}).missing).toEqual(['constructor.name', '__proto__', 'toString'])
    expect(() => nest({ '__proto__.x': 'y' })).toThrow()
    expect(() => nest({ 'a b': 'y' })).toThrow()
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })
  it('does not render objects, does not escape and does not run code', () => {
    expect(render('{{o}}', { o: { a: 1 } }).missing).toEqual(['o'])
    expect(render('{{a}}', { a: '<b>&"' }).text).toBe('<b>&"')
    expect(render('{{ 1+1 }} ${1+1}', {}).text).toBe('{{ 1+1 }} ${1+1}')
    expect(extractVars('{{a}}{{a}}{{b}}', null, '{{c}}')).toEqual(['a', 'b', 'c'])
  })
})

describe('SMS segmentation', () => {
  const s = (body: string) => segmentSms(body)
  it.each([
    [160, 'gsm7', 1], [161, 'gsm7', 2], [306, 'gsm7', 2], [307, 'gsm7', 3],
  ] as const)('%i GSM-7 characters', (n, encoding, segments) => expect(s('a'.repeat(n))).toMatchObject({ encoding, segments }))
  
  it('counts UTF-16 units, so an emoji is two, and extension characters are two septets', () => {
    expect(s('你'.repeat(70))).toMatchObject({ encoding: 'ucs2', segments: 1 })
    expect(s('你'.repeat(71))).toMatchObject({ segments: 2 })
    expect(s('你'.repeat(134))).toMatchObject({ segments: 2 })
    expect(s('你'.repeat(135))).toMatchObject({ segments: 3 })
    expect(s('😀'.repeat(35))).toMatchObject({ length: 70, segments: 1 })
    expect(s('😀'.repeat(36))).toMatchObject({ segments: 2 })
    expect(s('€'.repeat(80))).toMatchObject({ encoding: 'gsm7', length: 160, segments: 1 })
    expect(s('€'.repeat(81))).toMatchObject({ segments: 2 })
    expect(s('é')).toMatchObject({ encoding: 'gsm7' })
    expect(s('ç')).toMatchObject({ encoding: 'ucs2' })
  })
})

describe('simulated delivery', () => {
  const row = { status: 'sent', sentAt: '2026-01-05T09:00:00.000Z', failedReason: null }
  it('is queued before the delay and delivered after, without randomness', () => {
    const t = Date.parse(row.sentAt)
    const before = new Date(t + DELIVERY_DELAY_MS.sms - 1)
    const after = new Date(t + DELIVERY_DELAY_MS.sms)
    expect(deliveryView(row, 'sms', before).state).toBe('queued')
    expect(deliveryView(row, 'sms', after).state).toBe('delivered')
    expect(deliveryView(row, 'sms', after)).toEqual(deliveryView(row, 'sms', after))
  })
  it('fails only the marked test addresses', () => {
    expect(simulateSend('sms', '+1-555-0199')).toMatchObject({ ok: false })
    expect(simulateSend('sms', '+1-555-0191')).toEqual({ ok: true })
    expect(simulateSend('email', 'Bounce.x@example.com')).toMatchObject({ ok: false })
    expect(simulateSend('email', 'ana@example.com')).toEqual({ ok: true })
  })
})

describe('conversation summary', () => {
  const m = (id: string, direction: 'inbound' | 'outbound', sentAt: string, kind: 'message' | 'internal_comment' = 'message', body = id): CrmMessage =>
    ({ id, workspaceId: 'default', version: 1, createdAt: sentAt, updatedAt: sentAt, conversationId: 'c', direction, channel: 'chat', body, sentAt, kind, authorId: null })
  it('ignores comments for traffic, truncates the last customer text and is order independent', () => {
    const msgs = [m('b', 'outbound', '2026-01-02T00:00:00Z'), m('a', 'inbound', '2026-01-01T00:00:00Z', 'message', 'x'.repeat(900)), m('c', 'outbound', '2026-01-03T00:00:00Z', 'internal_comment')]
    const s = summarize(msgs)
    expect(s).toMatchObject({ messageCount: 2, inbound: 1, outbound: 1, comments: 1, awaitingReply: false, firstAt: '2026-01-01T00:00:00Z', lastAt: '2026-01-02T00:00:00Z' })
    expect(s.lastInbound?.body).toHaveLength(500)
    expect(summarize([...msgs].reverse())).toEqual(s)
    expect(summarize([])).toMatchObject({ messageCount: 0, awaitingReply: false, lastInbound: null })
  })
})

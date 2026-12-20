import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M14 Message Templates', () => {
  const h = useHarness()
  const c = coverage('M14', h)
  const tpl = (id: string) => h.db.get<Record<string, unknown>>('SELECT * FROM message_templates WHERE id = ?', id)!
  const versions = (id: string) => h.db.all<{ version_no: number; body: string }>('SELECT version_no, body FROM template_versions WHERE template_id = ? ORDER BY version_no', id)

  c.smoke('M14.A01', 'creates a template and infers its variables', async () => {
    const x = await h.ok('M14.A01', { name: 'Payment thanks', kind: 'email', subject: 'Thanks, {{customer.firstName}}', body: 'We received {{invoice.amount}}.' })
    expect(x).toMatchObject({ kind: 'email', versionNo: 1, archivedAt: null })
    expect(x.variables.map((v: { name: string }) => v.name)).toEqual(['customer.firstName', 'invoice.amount'])
    expect(tpl(x.id)).toMatchObject({ name: 'Payment thanks', head_version: 1 })
    expect((await h.ok('M14.A03', { text: 'Payment' })).items.map((i: { id: string }) => i.id)).toEqual([x.id])
  })
  c.invalid('M14.A01', 'unknown kind', { name: 'x', kind: 'pigeon', body: 'b' }, 'kind')
  it('M14.A01 refuses duplicate names, subject misuse and undeclared variables', async () => {
    expect(reason(await h.fail('M14.A01', { name: 'welcome', kind: 'email', subject: 's', body: 'b' }))).toBe('conflict')
    expect(reason(await h.fail('M14.A01', { name: 'A', kind: 'sms', subject: 's', body: 'b' }))).toBe('validation_failed')
    expect(reason(await h.fail('M14.A01', { name: 'B', kind: 'email', body: 'b' }))).toBe('validation_failed')
    const before = h.counts()
    const e = await h.run('M14.A01', { name: 'C', kind: 'sms', body: 'Hi {{customer.firstName}} {{x.y}}', variables: [{ name: 'customer.firstName' }] })
    expect(e.ok).toBe(false)
    if (!e.ok) expect(e.error.reason).toBe('validation_failed')
    expect(h.counts()).toEqual(before)
    expect(reason(await h.fail('M14.A01', { name: 'D', kind: 'sms', body: 'x', variables: [{ name: '__proto__' }] }))).toBe('validation_failed')
  })

  c.smoke('M14.A02', 'returns the head and earlier versions', async () => {
    const x = await h.ok('M14.A02', { templateId: 'tpl-c-versioned', includeVersions: true })
    expect(x).toMatchObject({ versionNo: 3, kind: 'email' })
    expect(x.versions.map((v: { versionNo: number }) => v.versionNo)).toEqual([1, 2])
    expect(x.variables).toHaveLength(3)
    expect((await h.ok('M14.A02', { templateId: 'tpl-c-versioned' })).versions).toEqual([])
  })
  c.invalid('M14.A02', 'missing id', {}, 'templateId')
  it('M14.A02 unknown and other-workspace ids are not_found', async () => {
    expect(reason(await h.fail('M14.A02', { templateId: 'nope' }))).toBe('not_found')
    expect((await h.run('M14.A02', { templateId: 'tpl-welcome' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M14.A03', 'filters by kind and hides archived templates unless asked', async () => {
    const sms = (await h.ok('M14.A03', { kind: 'sms' })).items.map((i: { id: string }) => i.id)
    expect(sms).toEqual(expect.arrayContaining(['tpl-followup-sms', 'tpl-c-sms-vars']))
    expect(sms).not.toContain('tpl-welcome')
    expect((await h.ok('M14.A03', {})).items.map((i: { id: string }) => i.id)).not.toContain('tpl-c-archived')
    expect((await h.ok('M14.A03', { includeArchived: true, text: 'spring' })).items.map((i: { id: string }) => i.id)).toEqual(['tpl-c-archived'])
    expect(await h.ok('M14.A03', { text: 'nothing like this' })).toMatchObject({ items: [], total: 0 })
  })
  c.invalid('M14.A03', 'limit above the cap', { limit: 101 }, 'limit')

  c.smoke('M14.A04', 'updates content, keeps the old head as a version', async () => {
    const x = await h.ok('M14.A04', { templateId: 'tpl-c-versioned', body: 'Hi {{customer.firstName}}, new text {{deal.name}}.' })
    expect(x).toMatchObject({ versionNo: 4, version: 2 })
    expect(x.variables.map((v: { name: string }) => v.name)).toContain('deal.name')
    expect(tpl('tpl-c-versioned').head_version).toBe(4)
    expect(versions('tpl-c-versioned').map((v) => v.version_no)).toEqual([1, 2, 3])
    expect(versions('tpl-c-versioned')[2]?.body).toContain('{{meeting.notes}}')
  })
  c.invalid('M14.A04', 'empty body', { templateId: 'tpl-c-versioned', body: '' }, 'body')
  it('M14.A04 refuses archived templates, stale versions and SMS subjects', async () => {
    expect(reason(await h.fail('M14.A04', { templateId: 'tpl-c-archived', body: 'x' }))).toBe('invalid_state')
    expect(reason(await h.fail('M14.A04', { templateId: 'tpl-c-versioned', body: 'x', expectedVersion: 7 }))).toBe('version_conflict')
    expect(reason(await h.fail('M14.A04', { templateId: 'tpl-c-sms-vars', body: 'x', subject: 'no' }))).toBe('validation_failed')
    expect(tpl('tpl-c-versioned').head_version).toBe(3)
  })

  c.smoke('M14.A05', 'archives an unreferenced template', async () => {
    const x = await h.ok('M14.A05', { templateId: 'tpl-c-unreferenced' })
    expect(x.archivedAt).toBe('2026-01-05T09:00:00.000Z')
    expect(tpl('tpl-c-unreferenced').archived_at).toBe('2026-01-05T09:00:00.000Z')
    expect((await h.ok('M14.A03', { text: 'holiday' })).items).toEqual([])
    expect(reason(await h.fail('M14.A05', { templateId: 'tpl-c-unreferenced' }))).toBe('invalid_state')
  })
  c.invalid('M14.A05', 'missing id', {}, 'templateId')
  it('M14.A05 is blocked by a campaign step, a published workflow step and the reminder setting', async () => {
    const campaign = await h.fail('M14.A05', { templateId: 'tpl-followup-sms' })
    expect(reason(campaign)).toBe('precondition_failed')
    expect(campaign.message).toMatch(/campaign/)
    expect(reason(await h.fail('M14.A05', { templateId: 'tpl-welcome' }))).toBe('precondition_failed')
    const reminder = await h.fail('M14.A05', { templateId: 'tpl-invoice-reminder' })
    expect(reminder.message).toMatch(/reminder template/)
    expect(tpl('tpl-invoice-reminder').archived_at).toBeNull()
  })

  c.smoke('M14.A06', 'copies a template under a new name', async () => {
    const x = await h.ok('M14.A06', { templateId: 'tpl-c-versioned', name: 'Meeting follow-up v2' })
    expect(x).toMatchObject({ kind: 'email', versionNo: 1, body: tpl('tpl-c-versioned').body })
    expect(x.id).not.toBe('tpl-c-versioned')
    expect(x.variables).toHaveLength(3)
    expect(tpl(x.id).name).toBe('Meeting follow-up v2')
  })
  c.invalid('M14.A06', 'empty name', { templateId: 'tpl-welcome', name: '' }, 'name')
  it('M14.A06 refuses a taken name and an unknown source', async () => {
    expect(reason(await h.fail('M14.A06', { templateId: 'tpl-welcome', name: 'Holiday greeting' }))).toBe('conflict')
    expect(reason(await h.fail('M14.A06', { templateId: 'ghost', name: 'x' }))).toBe('not_found')
  })

  c.smoke('M14.A07', 'replaces the declared variables', async () => {
    const x = await h.ok('M14.A07', { templateId: 'tpl-c-sms-vars', variables: [{ name: 'customer.firstName', required: true, sample: 'Kim' }, { name: 'appointment.date', required: false }, { name: 'extra' }] })
    expect(x.variables).toEqual([
      { name: 'customer.firstName', required: true, sample: 'Kim' }, { name: 'appointment.date', required: false, sample: null }, { name: 'extra', required: true, sample: null },
    ])
    expect(JSON.parse(tpl('tpl-c-sms-vars').variables_json as string)).toHaveLength(3)
  })
  c.invalid('M14.A07', 'empty variable name', { templateId: 'tpl-c-sms-vars', variables: [{ name: '' }] }, 'variables.0.name')
  it('M14.A07 must cover every variable in use, with no duplicates', async () => {
    expect(reason(await h.fail('M14.A07', { templateId: 'tpl-c-sms-vars', variables: [{ name: 'customer.firstName' }] }))).toBe('validation_failed')
    expect(reason(await h.fail('M14.A07', { templateId: 'tpl-c-sms-vars', variables: [{ name: 'customer.firstName' }, { name: 'customer.firstName' }, { name: 'appointment.date' }] }))).toBe('validation_failed')
    expect(JSON.parse(tpl('tpl-c-sms-vars').variables_json as string)).toHaveLength(2)
  })

  c.smoke('M14.A08', 'reports missing, unused and undeclared variables', async () => {
    expect(await h.ok('M14.A08', { templateId: 'tpl-c-versioned' })).toEqual({ ok: true, missing: [], unused: [], unknown: [] })
    expect(await h.ok('M14.A08', { templateId: 'tpl-c-versioned', variables: ['customer.firstName', 'colour'] })).toEqual({ ok: false, missing: ['meeting.date'], unused: ['colour'], unknown: [] })
    expect(await h.ok('M14.A08', { templateId: 'tpl-welcome' })).toMatchObject({ ok: false, unknown: ['customer.firstName'] })
  })
  c.invalid('M14.A08', 'variables is not a list', { templateId: 'tpl-welcome', variables: 'x' }, 'variables')

  c.smoke('M14.A09', 'renders samples, then contact and invoice data (reads M28 data)', async () => {
    const sample = await h.ok('M14.A09', { templateId: 'tpl-c-versioned' })
    expect(sample).toEqual({ subject: 'Following up, Sam', body: 'Hi Sam, thanks for meeting on 2026-01-12. Here is the recap: .', missing: [] })
    const inv = await h.ok('M14.A09', { templateId: 'tpl-invoice-reminder', invoiceId: 'inv-j6-d16' })
    expect(inv.body).toContain('INV-D16')
    expect(inv.body).toContain('1216.00 USD')
    expect(inv.body).toContain('Ivo')
    expect(inv.missing).toEqual([])
    const over = await h.ok('M14.A09', { templateId: 'tpl-c-versioned', data: { 'customer.firstName': 'Zed' } })
    expect(over.subject).toBe('Following up, Zed')
  })
  c.invalid('M14.A09', 'invoiceId is not text', { templateId: 'tpl-welcome', invoiceId: 5 }, 'invoiceId')
  it('M14.A09 names missing variables, never blanks them, and stores nothing', async () => {
    const before = h.counts()
    expect(await h.ok('M14.A09', { templateId: 'tpl-welcome' })).toMatchObject({ subject: 'Welcome, {{customer.firstName}}', missing: ['customer.firstName'] })
    expect(reason(await h.fail('M14.A09', { templateId: 'tpl-welcome', data: { '__proto__.x': 'y' } }))).toBe('validation_failed')
    expect(reason(await h.fail('M14.A09', { templateId: 'tpl-welcome', invoiceId: 'inv-j6-d16', contactId: 'contact-sarah-chen' }))).toBe('validation_failed')
    expect(reason(await h.fail('M14.A09', { templateId: 'tpl-welcome', invoiceId: 'ghost' }))).toBe('not_found')
    expect(h.counts()).toEqual(before)
  })

  c.smoke('M14.A10', 'restores an old version as a new head and keeps history', async () => {
    const x = await h.ok('M14.A10', { templateId: 'tpl-c-versioned', versionNo: 1 })
    expect(x).toMatchObject({ versionNo: 4, subject: 'Following up', body: 'Hi, thanks for meeting.' })
    expect(tpl('tpl-c-versioned')).toMatchObject({ head_version: 4, body: 'Hi, thanks for meeting.' })
    expect(versions('tpl-c-versioned').map((v) => v.version_no)).toEqual([1, 2, 3])
  })
  c.invalid('M14.A10', 'version zero', { templateId: 'tpl-c-versioned', versionNo: 0 }, 'versionNo')
  it('M14.A10 refuses an unknown version, an archived template and a stale version', async () => {
    expect(reason(await h.fail('M14.A10', { templateId: 'tpl-c-versioned', versionNo: 99 }))).toBe('not_found')
    expect(reason(await h.fail('M14.A10', { templateId: 'tpl-c-archived', versionNo: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M14.A10', { templateId: 'tpl-c-versioned', versionNo: 1, expectedVersion: 9 }))).toBe('version_conflict')
    expect(tpl('tpl-c-versioned').head_version).toBe(3)
  })

  c.complete()
})

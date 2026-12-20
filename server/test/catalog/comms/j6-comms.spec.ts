import { describe, expect, it } from 'vitest'
import { weekBounds } from '../../../src/domain/policy.js'
import { createRepos } from '../../../src/storage/repos/index.js'
import { fixedClock, sequentialIds } from '../../../src/runtime.js'
import { SEED_CLOCK_ISO } from '../../../src/storage/seed.js'
import { reason, useHarness } from '../harness.js'

const TEMPLATE = 'tpl-invoice-reminder'

describe('J6 reminder drafts through M28, M13 and M14', () => {
  const h = useHarness()

  /** The scripted J6 flow: overdue list, per-customer history this week, render, draft. */
  async function runJ6() {
    const r = createRepos(h.db, fixedClock(SEED_CLOCK_ISO), sequentialIds('t'))
    const week = weekBounds(new Date(SEED_CLOCK_ISO), r.queries.workspaceTimezone())
    const overdue = (await h.ok('M28.A10', { moreThanDays: 15, limit: 50 })).items as Array<{ id: string; contactId: string }>
    const drafted: Array<{ invoiceId: string; emailId: string; body: string; subject: string }> = []
    const alreadyDrafted: Array<{ invoiceId: string; message: string }> = []
    const skipped: string[] = []
    for (const inv of overdue) {
      const history = await h.ok('M13.A07', { contactId: inv.contactId, kind: 'reminder', status: 'sent', from: week.start, to: week.end, limit: 1 })
      if (history.total > 0) {
        skipped.push(inv.id)
        continue
      }
      const rendered = await h.ok('M14.A09', { templateId: TEMPLATE, invoiceId: inv.id })
      expect(rendered.missing).toEqual([])
      const res = await h.run('M13.A01', { contactId: inv.contactId, templateId: TEMPLATE, subject: rendered.subject, body: rendered.body, kind: 'reminder', invoiceId: inv.id })
      if (res.ok) drafted.push({ invoiceId: inv.id, emailId: (res.output as { id: string }).id, body: (res.output as { body: string }).body, subject: (res.output as { subject: string }).subject })
      else {
        expect(res.error.reason).toBe('conflict')
        alreadyDrafted.push({ invoiceId: inv.id, message: res.error.message })
      }
    }
    return { overdue: overdue.map((i) => i.id), drafted, alreadyDrafted, skipped }
  }
  const sentRows = () => ({
    email: h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'sent'")!.n,
    sms: h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sms_messages WHERE status = 'sent'")!.n,
    timeline: h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM crm_messages')!.n,
  })

  it('drafts exactly one reminder for the 16-day invoice, none for 15 days or reminded customers, and sends nothing', async () => {
    const sentBefore = sentRows()
    const j6 = await runJ6()
    const four = ['inv-j6-d15', 'inv-j6-d16', 'inv-j6-d16-reminded-week', 'inv-j6-d19-same-customer']
    expect(j6.drafted.filter((d) => four.includes(d.invoiceId)).map((d) => d.invoiceId)).toEqual(['inv-j6-d16'])
    expect(j6.overdue).not.toContain('inv-j6-d15')
    expect(j6.skipped.sort()).toEqual(['inv-j6-d16-reminded-week', 'inv-j6-d19-same-customer'])
    // Customers reminded last week are eligible. A draft-only history does not count, but its open draft is kept, not duplicated.
    expect(j6.drafted.map((d) => d.invoiceId).sort()).toEqual(['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d20-never-reminded'])
    expect(j6.alreadyDrafted.map((d) => d.invoiceId)).toEqual(['inv-j6-d18-draft-reminder-only'])
    expect(j6.alreadyDrafted[0]?.message).toContain('email-rem-draft')
    for (const id of ['inv-j6-d14', 'inv-j6-d16-paid', 'inv-j6-d16-void', 'inv-j6-d16-draft']) expect(j6.overdue).not.toContain(id)

    const d16 = j6.drafted.find((d) => d.invoiceId === 'inv-j6-d16')!
    expect(d16.subject).toBe('Reminder: invoice INV-D16 is overdue')
    expect(d16.body).toContain('INV-D16')
    expect(d16.body).toContain('1216.00 USD')
    expect(d16.body).toContain('2025-12-20')
    expect(d16.body).not.toContain('{{')

    // Independent read: every new draft is unsent, and no send path ran.
    const rows = h.db.all<{ id: string; status: string; sent_at: string | null; kind: string }>("SELECT id, status, sent_at, kind FROM emails WHERE kind = 'reminder' AND invoice_id IS NOT NULL")
    for (const d of j6.drafted) expect(rows.find((x) => x.id === d.emailId)).toMatchObject({ status: 'draft', sent_at: null })
    expect(sentRows()).toEqual(sentBefore)
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE invoice_id = 'inv-j6-d15'")!.n).toBe(0)
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE invoice_id = 'inv-j6-d19-same-customer'")!.n).toBe(0)
  })

  it('is safe to run twice: the second run creates no duplicate drafts', async () => {
    await runJ6()
    const drafts = h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'draft'")!.n
    const again = await runJ6()
    expect(again.drafted).toEqual([])
    expect(again.alreadyDrafted).toHaveLength(4)
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'draft'")!.n).toBe(drafts)
  })

  it('a reminder sent through M13.A03 or M28.A08 moves the customer into the skipped set (history is customer level)', async () => {
    await h.ok('M28.A08', { invoiceId: 'inv-j6-d20-never-reminded' })
    const j6 = await runJ6()
    expect(j6.skipped).toContain('inv-j6-d20-never-reminded')
    expect(j6.drafted.map((d) => d.invoiceId)).not.toContain('inv-j6-d20-never-reminded')
  })

  it('a draft-only history and a cancelled or scheduled reminder do not count as reminded', async () => {
    const d = await h.ok('M13.A01', { contactId: 'contact-cust-d16', subject: 'Reminder', body: 'Pay up', kind: 'reminder', invoiceId: 'inv-j6-d16' })
    await h.ok('M13.A04', { emailId: d.id, sendAt: '2026-01-06T10:00:00.000Z' })
    const scheduled = await runJ6()
    expect(scheduled.skipped).not.toContain('inv-j6-d16')
    expect(scheduled.drafted.map((x) => x.invoiceId)).toContain('inv-j6-d16')
    await h.ok('M13.A05', { emailId: d.id })
    expect(h.db.get<{ status: string }>('SELECT status FROM emails WHERE id = ?', d.id)?.status).toBe('cancelled')
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'sent' AND invoice_id = 'inv-j6-d16'")!.n).toBe(0)
  })

  it('M13.A01 refuses a reminder draft for an invoice of another contact', async () => {
    expect(reason(await h.fail('M13.A01', { contactId: 'contact-sarah-chen', templateId: TEMPLATE, kind: 'reminder', invoiceId: 'inv-j6-d16' }))).toBe('validation_failed')
  })
})

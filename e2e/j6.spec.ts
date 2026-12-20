import { expect, expectBudgets, requireHooks, send, test, traces } from './fixtures'

interface Email {
  invoice_id: string | null
  kind: string
  status: string
}
const DRAFTED = ['inv-j6-d16', 'inv-j6-d20-never-reminded']
/** Not drafted: exactly 15 days, reminded this week (two invoices), not yet overdue. */
const LEFT_ALONE = ['inv-j6-d14', 'inv-j6-d15', 'inv-j6-d16-reminded-week', 'inv-j6-d19-same-customer']

const REFS = ['inv-j6-d16', 'contact-cust-d16', 'inv-j6-d20-never-reminded', 'contact-cust-d20-never-reminded', 'tpl-invoice-reminder']

test('J6: reminder drafts for invoices overdue by more than 15 days, and nothing is sent', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  const ids = [...DRAFTED, ...LEFT_ALONE]
  const sentBefore = (await state.rows<Email>('emails', { status: 'sent' })).length
  const before = await state.hash()

  // The planner may use only ids that the user wrote, so the message names the invoices, customers and template.
  await send(page, `e2e-j6-draft: List overdue invoices, check this week's reminder emails, render the template and draft a reminder email for each invoice more than 15 days overdue: ${REFS.join(' ')}`)
  // The steps run without a confirmation card: drafts are not sent and are easy to remove.
  await expect(page.getByTestId('counts')).toBeVisible()
  await expect(page.getByTestId('partial')).toHaveCount(0)
  await expect(page.getByTestId('error')).toHaveCount(0)

  await expect.poll(async () => (await state.rows<Email>('emails', { invoice_id: ids.join(','), kind: 'reminder', status: 'draft' })).map((e) => e.invoice_id).sort()).toEqual([...DRAFTED].sort())
  const emails = await state.rows<Email>('emails', { invoice_id: ids.join(',') })
  // The 15-day invoice and the customer reminded this week get no new draft.
  for (const id of LEFT_ALONE) expect(emails.filter((e) => e.invoice_id === id && e.status === 'draft')).toEqual([])
  // Nothing was sent.
  expect((await state.rows<Email>('emails', { status: 'sent' })).length).toBe(sentBefore)
  const after = await state.hash()
  expect(after.tables.emails).toBe((before.tables.emails ?? 0) + DRAFTED.length)
  expect(after.tables.invoices).toBe(before.tables.invoices)

  const [trace] = await traces(page)
  // The executor may reorder independent steps, so the actions are compared as a sorted list.
  expect(trace?.steps.map((s) => s.actionId).sort()).toEqual(['M13.A01', 'M13.A01', 'M13.A07', 'M13.A07', 'M14.A09', 'M14.A09', 'M28.A10'])
  expect(trace?.steps.every((s) => s.status === 'succeeded')).toBe(true)
  expectBudgets(await traces(page))
})

import { J3_ALL, J3_EXPECTED, J3_LEADS } from './journeys'
import { approve, expect, expectBudgets, requireHooks, send, test, traces } from './fixtures'

// J3 changes seed leads, so it runs once per data dir and on the desktop project only.
test('J3: new leads without a booked appointment get tasks, and booked leads are left alone', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  await send(page, `e2e-j3-read: Find new leads without a booked appointment: ${J3_ALL.join(' ')}`)
  await expect(page.getByTestId('step')).toHaveCount(2)
  await expect(page.getByTestId('step').first()).toContainText('Search leads')

  const before = await state.hash()
  await send(page, 'e2e-j3-create: Create tasks to book an intro call for the leads without a booked appointment.')
  const card = page.getByTestId('confirmation')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('confirmation-count')).toContainText(`${J3_EXPECTED.length} records will change`)
  // The preview wrote nothing.
  expect(await state.hash()).toEqual(before)
  expect(await state.rows('tasks', { lead_id: J3_ALL.join(',') })).toEqual([])

  await approve(page)
  await expect(page.getByRole('log')).toContainText(`Done. ${J3_EXPECTED.length} of ${J3_EXPECTED.length} steps completed.`)

  // The stored tasks are exactly the previewed ones. The booked leads have none.
  await expect.poll(async () => (await state.rows<{ lead_id: string }>('tasks', { lead_id: J3_ALL.join(',') })).map((t) => t.lead_id).sort()).toEqual([...J3_EXPECTED].sort())
  expect(await state.rows('tasks', { lead_id: J3_LEADS.booked.join(',') })).toEqual([])
  const after = await state.hash()
  expect(after.tables.tasks).toBe((before.tables.tasks ?? 0) + J3_EXPECTED.length)
  expect(after.tables.leads).toBe(before.tables.leads)

  expectBudgets(await traces(page))
})

test('J3: declining the batch leaves every table as it was', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  await send(page, `e2e-j3-read: Find new leads without a booked appointment: ${J3_ALL.join(' ')}`)
  await expect(page.getByTestId('step')).toHaveCount(2)
  const before = await state.hash()
  await send(page, 'e2e-j3-create: Create tasks to book an intro call for the leads without a booked appointment.')
  await expect(page.getByTestId('confirmation')).toBeVisible()
  await page.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(page.getByRole('log')).toContainText('Nothing was changed.')
  expect(await state.hash()).toEqual(before)
})

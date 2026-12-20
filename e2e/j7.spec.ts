import { expect, expectBudgets, requireHooks, send, test, traces } from './fixtures'

const SARAHS = ['contact-sarah-chen', 'contact-sarah-okafor']
interface Contact {
  id: string
  owner_id: string | null
}
// J7 variants for tool failure and partial success are in recovery.spec.ts and retry.spec.ts.

test('J7: an ambiguous name gets one question, no write happens before the choice, then only the chosen record changes', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  const before = await state.rows<Contact>('contacts', { id: SARAHS.join(',') })
  expect(before).toHaveLength(2)
  const hash = await state.hash()

  await send(page, 'e2e-j7-ambiguous: Search contacts for Sarah, then assign contact owner u-rep-eli to her')
  const choices = page.getByRole('group').getByRole('button')
  // Other specs may have added a third Sarah to the shared data dir, so the count is a lower bound.
  await expect(choices.filter({ hasText: 'Okafor' })).toHaveCount(1)
  await expect(choices.filter({ hasText: 'Chen' }).first()).toBeVisible()
  expect(await choices.count()).toBeGreaterThanOrEqual(2)
  // No write before the choice.
  expect(await state.hash()).toEqual(hash)

  await choices.filter({ hasText: 'Okafor' }).click()
  await expect.poll(async () => (await state.rows<Contact>('contacts', { id: 'contact-sarah-okafor' }))[0]?.owner_id).toBe('u-rep-eli')
  // The other Sarah is unchanged.
  expect((await state.rows<Contact>('contacts', { id: 'contact-sarah-chen' }))[0]).toEqual(before.find((c) => c.id === 'contact-sarah-chen'))
  expectBudgets(await traces(page))
})

test('J7: an unsupported request gets an honest answer and changes nothing', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  const before = await state.hash()
  await send(page, 'e2e-j7-unsupported: Search contacts to book me a flight to Lisbon')
  await expect(page.getByRole('log')).toContainText('I cannot book flights')
  await expect(page.getByTestId('step')).toHaveCount(0)
  await expect(page.getByTestId('confirmation')).toHaveCount(0)
  expect(await state.hash()).toEqual(before)
  const [trace] = await traces(page)
  expect(trace?.steps).toEqual([])
  expectBudgets(await traces(page))
})

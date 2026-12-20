import { audit, expect, openList, send, test, uniqueMessage } from './fixtures'

const SIX = 'task-dup-a task-dup-b task-okafor-contract task-omar-intro task-prior-1 task-prior-2'

// Declining changes nothing, so this spec is safe at any width and in any order.
test('the card shows counts and examples, Decline leaves state unchanged, and the card does not return after reload', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  const found = await page.getByRole('log').getByText(/found \d+ result/).first().textContent()
  const before = /found (\d+) result/.exec(found ?? '')?.[1]
  expect(before).toBeTruthy()

  await send(page, uniqueMessage('e2e-bulk-decline', `cancel ${SIX}`))
  const card = page.getByTestId('confirmation')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('confirmation-count')).toContainText('6 records will change')
  await card.getByText('Show examples').click()
  await expect(card.locator('details li')).toHaveCount(5)
  await audit(page, 'confirmation card')

  // A reload brings the same pending card back, once.
  await page.reload()
  await expect(page.getByTestId('confirmation')).toHaveCount(1)
  await page.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(page.getByTestId('confirmation-status').first()).toContainText('Declined. Nothing was changed.')
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Decline', exact: true })).toHaveCount(0)

  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  await expect(page.getByRole('log')).toContainText(`found ${before} result`)
  await openList(page)
  await expect(page.getByRole('navigation', { name: 'Conversations' }).getByRole('button').first()).toBeVisible()
})

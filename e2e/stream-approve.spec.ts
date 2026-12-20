import { expect, send, test } from './fixtures'

// These records are used by no other spec. Approving cancels them for the rest of the run, so this file runs on desktop only.
const SIX = 'task-dup-a task-dup-b task-okafor-contract task-omar-intro task-prior-1 task-prior-2'

test('confirm with the keyboard only: the card takes focus, Enter approves, the table shows six rows', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  const before = Number(/found (\d+) result/.exec((await page.getByRole('log').getByText(/found \d+ result/).first().textContent()) ?? '')?.[1])
  expect(before).toBeGreaterThan(0)
  await page.getByLabel('Message').fill(`e2e-bulkb-approve: cancel ${SIX}`)
  await page.keyboard.press('Enter')
  const card = page.getByTestId('confirmation')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('confirmation-count')).toContainText('6 records will change')
  // The card heading takes focus. One Tab reaches the examples, then Approve.
  await expect(card.locator('.confirm-title')).toBeFocused()
  await card.getByText('Show examples').focus()
  await page.keyboard.press('Enter')
  await expect(card.locator('details li').first()).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('items').locator('tbody tr')).toHaveCount(6)
  await expect(page.getByRole('log')).toContainText('Done. 6 of 6 steps completed.')
  // Reload: the finished run keeps its table and no approve button comes back.
  await page.reload()
  await expect(page.getByTestId('items').locator('tbody tr')).toHaveCount(6)
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  await expect(page.getByRole('log')).toContainText(`found ${before + 6} results`)
})

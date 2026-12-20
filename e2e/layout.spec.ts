import { expect, noOverflow, openList, send, test, partialMessage, uniqueMessage } from './fixtures'

test('no page-level horizontal scroll and tap targets are at least 44px, with a long table', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  await send(page, uniqueMessage('e2e-bulk-decline', 'cancel task-dup-a task-dup-b task-okafor-contract task-omar-intro task-prior-1 task-prior-2'))
  await expect(page.getByTestId('confirmation')).toBeVisible()
  await noOverflow(page)
  await send(page, partialMessage('layout'))
  await expect(page.getByTestId('items').or(page.getByTestId('partial')).first()).toBeVisible()
  await noOverflow(page)
  await openList(page)
  for (const name of ['New chat', 'Send']) {
    const b = await page.getByRole('button', { name, exact: true }).first().boundingBox()
    if (b) expect(b.height).toBeGreaterThanOrEqual(44)
  }
})

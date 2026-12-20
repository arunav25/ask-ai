import { expect, openList, partialMessage, send, test, uniqueMessage } from './fixtures'

test('@portable a new chat shows an empty state, and a conversation list with no items says so', async ({ page }) => {
  await page.route('**/api/conversations?*', (route) => route.fulfill({ json: { items: [], nextCursor: null } }))
  await page.goto('/')
  await openList(page)
  await expect(page.getByText('No conversations yet.')).toBeVisible()
  await expect(page.getByText('No messages yet')).toBeVisible()
  await expect(page.getByTestId('step')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
})

test('a search with no results is shown differently from a failed request', async ({ page }) => {
  await page.goto('/')
  await send(page, uniqueMessage('e2e-zero-results', 'search contacts for Zzyzx'))
  await expect(page.getByRole('log')).toContainText('found 0 results')
  await expect(page.getByTestId('partial')).toHaveCount(0)
  await expect(page.getByTestId('error')).toHaveCount(0)
  await expect(page.getByTestId('step')).toContainText('Done')

  // A request for a record that does not exist is a failed step with a reason.
  await send(page, partialMessage('empty-vs-invalid'))
  await expect(page.getByTestId('partial')).toBeVisible()
})

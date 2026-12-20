import { expect, openList, send, test, partialMessage, uniqueMessage } from './fixtures'

test('a reload keeps the conversation list, the active chat and the run details', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  const text = partialMessage('history')
  await send(page, text)
  await expect(page.getByTestId('counts')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('message').filter({ hasText: text })).toBeVisible()
  await expect(page.getByTestId('step')).toHaveCount(2)
  await expect(page.getByTestId('partial')).toBeVisible()
  await openList(page)
  await expect(page.getByRole('navigation', { name: 'Conversations' }).getByRole('button', { name: text.slice(0, 45) })).toHaveAttribute('aria-current', 'page')
})

test('a new chat starts empty and switching back shows the right history', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  const first = uniqueMessage('e2e-answer', 'chat-one')
  await send(page, first)
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  await openList(page)
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.getByText('No messages yet')).toBeVisible()
  const second = uniqueMessage('e2e-clarify', 'chat-two')
  await send(page, second)
  await expect(page.getByText('Which contact do you mean?')).toBeVisible()
  await openList(page)
  await page.getByRole('navigation', { name: 'Conversations' }).getByRole('button', { name: first }).click()
  await expect(page.getByTestId('message').filter({ hasText: first })).toBeVisible()
  await expect(page.getByText('Which contact do you mean?')).toHaveCount(0)
})

test('@portable an unknown conversation id in the URL shows an empty chat, not an error', async ({ page, allowConsole, allowFailure }) => {
  allowConsole(/404|Failed to load resource/)
  allowFailure(/\/api\/conversations\/does-not-exist 404/)
  await page.goto('/#c=does-not-exist')
  await expect(page.getByText('No messages yet')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

import { expect, send, test, uniqueMessage } from './fixtures'

test('while the answer is on its way the page shows progress and blocks a second send', async ({ page }) => {
  await page.goto('/')
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  // The test releases the response itself. No timer decides the outcome.
  await page.route('**/api/chat/stream', async (route) => {
    await gate
    await route.continue()
  })
  const text = uniqueMessage('e2e-answer', 'loading')
  await send(page, text)
  const sendButton = page.getByRole('button', { name: 'Send' })
  await expect(page.getByTestId('timeline')).toBeVisible()
  await expect(sendButton).toBeDisabled()
  await expect(sendButton).toHaveAttribute('aria-busy', 'true')
  await expect(page.getByTestId('message').filter({ hasText: text })).toBeVisible()

  release()
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  await expect(page.getByTestId('timeline')).toHaveCount(0)
  await expect(sendButton).toBeEnabled()
})

test('@portable a turn is answered by whatever provider the server runs', async ({ page }) => {
  await page.goto('/')
  await send(page, uniqueMessage('hello', 'portable'))
  // The mock provider without a script echoes the message. Only the shape is checked here.
  await expect(page.getByTestId('message')).toHaveCount(2)
  await expect(page.getByTestId('message').last()).toContainText('Ask AI')
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
})

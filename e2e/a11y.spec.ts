import { audit, expect, openList, send, test, partialMessage, uniqueMessage } from './fixtures'

const NETWORK = /Failed to load resource|net::ERR/

test('axe finds no serious or critical violations in the main states', async ({ page, allowConsole, allowFailure }) => {
  allowConsole(NETWORK)
  // These tests cut the stream or the connection on purpose.
  allowFailure(/\/api\/(chat\/stream|turns\/[\w-]+\/events).* net::ERR_(FAILED|INCOMPLETE_CHUNKED_ENCODING)/)
  await page.goto('/')
  await audit(page, 'empty')

  await send(page, uniqueMessage('e2e-answer', 'axe'))
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  await audit(page, 'answer')

  await send(page, partialMessage('axe'))
  await expect(page.getByTestId('partial')).toBeVisible()
  await audit(page, 'partial result with details')
  await page.locator('details.step-details').first().locator('summary').click()
  await audit(page, 'details open')

  await openList(page)
  await audit(page, 'conversation list open')
  await page.keyboard.press('Escape')

  // Error state: the request cannot reach the server.
  await page.route('**/api/chat/stream', (route) => route.abort('failed'))
  await send(page, uniqueMessage('e2e-answer', 'axe-offline'))
  await expect(page.getByRole('alert')).toBeVisible()
  await audit(page, 'network error')
})

test('axe on a streaming state', async ({ page, allowConsole, allowFailure }) => {
  allowConsole(NETWORK)
  // These tests cut the stream or the connection on purpose.
  allowFailure(/\/api\/(chat\/stream|turns\/[\w-]+\/events).* net::ERR_(FAILED|INCOMPLETE_CHUNKED_ENCODING)/)
  await page.goto('/')
  // Hold the stream open after the first event, so the progress timeline is on screen.
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `id: 1\nevent: turn_started\ndata: ${JSON.stringify({ seq: 1, type: 'turn_started', turnId: 'x', conversationId: 'c', userMessage: { id: 'u', role: 'user', content: 'working', createdAt: 't' } })}\n\nid: 2\nevent: step\ndata: ${JSON.stringify({ seq: 2, type: 'step', step: { id: 's1', actionId: 'M06.A03', name: 'Search tasks', status: 'running' } })}\n\n`,
    })
  })
  await page.route('**/api/turns/**', (route) => route.abort('failed'))
  await send(page, 'working')
  await expect(page.getByTestId('live-step')).toContainText('Search tasks')
  await audit(page, 'streaming')
})

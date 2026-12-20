import { counts, expect, send, test, partialMessage, uniqueMessage } from './fixtures'

const NETWORK = /Failed to load resource|net::ERR/

test('a network error shows an actionable alert and Retry succeeds without a duplicate message', async ({ page, request, allowConsole, allowFailure }) => {
  allowConsole(NETWORK)
  // These tests cut the stream or the connection on purpose.
  allowFailure(/\/api\/(chat\/stream|turns\/[\w-]+\/events).* net::ERR_(FAILED|INCOMPLETE_CHUNKED_ENCODING)/)
  await page.goto('/')
  let blocked = true
  await page.route('**/api/chat/stream', (route) => (blocked ? route.abort('failed') : route.continue()))
  const text = uniqueMessage('e2e-answer', 'network')
  await send(page, text)
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Could not reach the server')
  await expect(page.getByText('Not delivered')).toBeVisible()
  blocked = false
  await alert.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('Not delivered')).toHaveCount(0)
  await expect(page.getByTestId('message').filter({ hasText: text })).toHaveCount(1)
  const mine = (await counts(request)).filter((c) => c.title.startsWith(text.slice(0, 45)))
  expect(mine).toHaveLength(1)
  expect(mine[0]?.messageCount).toBe(2)
})

test('a provider failure is retryable and the retry adds no second user message', async ({ page, request, allowConsole, allowFailure }) => {
  allowConsole(NETWORK)
  // These tests cut the stream or the connection on purpose.
  allowFailure(/\/api\/(chat\/stream|turns\/[\w-]+\/events).* net::ERR_(FAILED|INCOMPLETE_CHUNKED_ENCODING)/)
  await page.goto('/')
  const text = uniqueMessage('e2e-flaky', 'provider')
  await send(page, text)
  await expect(page.getByRole('alert')).toContainText('could not answer')
  await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Recovered. The model answered on the retry.')).toBeVisible()
  await expect(page.getByTestId('message').filter({ hasText: text })).toHaveCount(1)
  const mine = (await counts(request)).filter((c) => c.title.startsWith(text.slice(0, 45)))
  expect(mine[0]?.messageCount).toBe(2)
})

test('a dropped stream resumes from the last event id with no duplicate writes', async ({ page, request, allowConsole, allowFailure }) => {
  allowConsole(NETWORK)
  // These tests cut the stream or the connection on purpose.
  allowFailure(/\/api\/(chat\/stream|turns\/[\w-]+\/events).* net::ERR_(FAILED|INCOMPLETE_CHUNKED_ENCODING)/)
  await page.goto('/')
  // The e2e server cuts the POST stream before event 4. The browser resumes with GET ...?after=3.
  await page.route('**/api/chat/stream', (route) => route.continue({ headers: { ...route.request().headers(), 'x-e2e-drop-after': '4' } }))
  const resumes: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/events?after=')) resumes.push(r.url())
  })
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/chat/stream')) posts.push(r.url())
  })
  const text = partialMessage('drop')
  await send(page, text)
  await expect(page.getByTestId('counts')).toHaveText('1 done, 1 failed, 0 not run, 0 pending')
  expect(resumes.length).toBeGreaterThanOrEqual(1)
  expect(resumes[0]).toMatch(/after=3$/)
  expect(posts).toHaveLength(1)
  const mine = (await counts(request)).filter((c) => c.title.startsWith(text.slice(0, 45)))
  expect(mine).toHaveLength(1)
  expect(mine[0]?.messageCount).toBe(2)
  await expect(page.getByTestId('message').filter({ hasText: text })).toHaveCount(1)
})

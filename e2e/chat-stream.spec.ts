import { expect, send, test, partialMessage, uniqueMessage } from './fixtures'

test('send shows the user message at once, streams step progress, then the answer', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Ask AI' })).toBeVisible()
  const text = partialMessage('show me tasks')
  await send(page, text)
  await expect(page.getByTestId('message').filter({ hasText: text }).first()).toBeVisible()
  // Progress comes from executor events. The final card lists the same steps.
  await expect(page.getByTestId('run').getByTestId('step')).toHaveCount(2)
  await expect(page.getByTestId('counts')).toHaveText('1 done, 1 failed, 0 not run, 0 pending')
  await expect(page.getByTestId('partial')).toContainText('Finished work is not repeated')
  await expect(page.getByTestId('timeline')).toHaveCount(0)
  // Details are collapsed by default and open on demand.
  const details = page.locator('details.step-details').first()
  await expect(details).not.toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).toContainText('M06.A03')
})

test('a plain answer and a clarification question arrive without steps', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  await send(page, uniqueMessage('e2e-answer'))
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  await send(page, uniqueMessage('e2e-clarify'))
  await expect(page.getByText('Which contact do you mean?')).toBeVisible()
  await expect(page.getByTestId('run')).toHaveCount(0)
})

test('the stream carries no private fields', async ({ page, request, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  const res = await request.post('/api/chat/stream', { data: { message: partialMessage('raw'), turnId: crypto.randomUUID() } })
  const body = await res.text()
  expect(body).toContain('event: done')
  expect(body).not.toMatch(/"(args|output|token|reasoning)"/)
})

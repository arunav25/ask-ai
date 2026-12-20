import { expect, test } from './fixtures'

// These tests prove that the guard in fixtures.ts works. A test marked "fail" passes only when the guard fails it.
test.describe('@portable the guard fails a test on an unexpected problem', () => {
  test('a console error', async ({ page }) => {
    test.fail()
    await page.goto('/')
    await page.evaluate(() => console.error('unexpected console error'))
  })

  test('an API error response that was not allowed', async ({ page, allowFailure }) => {
    test.fail()
    allowFailure(/GET .*\/api\/known-missing 404/)
    await page.goto('/')
    await page.route('**/api/other-failure', (route) => route.fulfill({ status: 500, body: 'no' }))
    await page.evaluate(() => fetch('/api/other-failure'))
  })

  test('a request that fails at the network level', async ({ page }) => {
    test.fail()
    await page.goto('/')
    await page.route('**/api/dropped', (route) => route.abort('failed'))
    await page.evaluate(() => fetch('/api/dropped').catch(() => undefined))
  })
})

test('@portable an allowed failure passes, and a pattern that is too broad is refused', async ({ page, allowFailure, allowConsole }) => {
  allowFailure(/GET .*\/api\/known-missing 404/)
  allowConsole(/Failed to load resource.*404/)
  await page.goto('/')
  await page.route('**/api/known-missing', (route) => route.fulfill({ status: 404, body: 'none' }))
  const status = await page.evaluate(async () => (await fetch('/api/known-missing')).status)
  expect(status).toBe(404)
  expect(() => allowFailure(/./)).toThrow(/too broad/)
})

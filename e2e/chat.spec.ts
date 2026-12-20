import { type Page, expect, test } from '@playwright/test'

function collectProblems(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  return problems
}

test('chat turn shows the reply, keeps history after reload, and logs no console errors', async ({ page }) => {
  const problems = collectProblems(page)

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Ask AI' })).toBeVisible()

  await page.getByLabel('Message').fill('hello there')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Mock reply #1: you said "hello there"')).toBeVisible()

  await page.reload()
  await expect(page.getByText('Mock reply #1: you said "hello there"')).toBeVisible()

  expect(problems).toEqual([])
})

test('a provider failure shows an alert and Enter submits', async ({ page }) => {
  const problems = collectProblems(page)
  await page.goto('/')
  await page.getByLabel('Message').fill('[[mock:error]]')
  await page.getByLabel('Message').press('Enter')
  await expect(page.getByRole('alert')).toContainText('could not answer')
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  // The browser reports the 502 response itself as a console error. Nothing else is allowed.
  expect(problems.filter((p) => !p.includes('502'))).toEqual([])
})

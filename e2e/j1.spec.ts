import { type Page, expect, test } from '@playwright/test'

async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message').fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

async function conversationId(page: Page): Promise<string> {
  const id = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const v = localStorage.getItem(localStorage.key(i) as string)
      if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v
    }
    return null
  })
  expect(id).toBeTruthy()
  return id as string
}

interface Trace {
  status: string
  steps: Array<{ actionId: string; status: string; outcome?: string; verified: string }>
  planner: { calls: number; tokens: { input: number } }
  retrieval: { candidates: Array<{ actionId: string }> }
}
async function traces(page: Page): Promise<Trace[]> {
  const res = await page.request.get(`/api/conversations/${await conversationId(page)}/traces`)
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { traces: Trace[] }).traces
}

test('J1: a missing email gives one question, then one verified contact', async ({ page }) => {
  await page.goto('/')
  await send(page, 'Create a contact named Sarah Chen')
  await expect(page.getByText('What email address should I use for Sarah Chen?').first()).toBeVisible()
  await expect(page.getByTestId('step')).toHaveCount(0)

  await send(page, 'sarah.e2e@example.test')
  const step = page.getByTestId('step')
  await expect(step).toHaveCount(1)
  await expect(step).toContainText('Create contact')
  await expect(step).toContainText('Done · verified by a separate read')
  await expect(page.getByRole('log')).toContainText('Verified by a separate read.')

  const t = await traces(page)
  expect(t).toHaveLength(2)
  expect(t[0]?.steps).toEqual([])
  expect(t[1]?.steps).toEqual([expect.objectContaining({ actionId: 'M01.A01', status: 'succeeded', outcome: 'written', verified: 'yes' })])
  expect(t[1]?.planner.calls).toBe(1)
  expect(t[1]?.retrieval.candidates.map((c) => c.actionId)).toContain('M01.A01')

  // The history survives a reload.
  await page.reload()
  await expect(page.getByText('Verified by a separate read.')).toBeVisible()
})

test('J1 owner variant: the owner is looked up and assigned with the returned contact id', async ({ page }) => {
  await page.goto('/')
  await send(page, 'Create a contact named Priya Nair, priya.e2e@example.test, owner Ana Reyes')
  const steps = page.getByTestId('step')
  await expect(steps).toHaveCount(3)
  await expect(steps.nth(2)).toContainText('Assign contact owner')
  await expect(steps.nth(2)).toContainText('Done')
  const t = await traces(page)
  expect(t[0]?.steps.map((s) => s.actionId)).toEqual(['M48.A03', 'M01.A01', 'M01.A07'])
  expect(t[0]?.steps.every((s) => s.status === 'succeeded')).toBe(true)
})

test('J1 duplicate retry does not create a second contact', async ({ page }) => {
  await page.goto('/')
  await send(page, 'Create a contact named Dana Cole, dana.e2e@example.test')
  await expect(page.getByTestId('step')).toContainText('Done · verified by a separate read')
  await send(page, 'Create a contact named Dana Cole, dana.e2e@example.test')
  await expect(page.getByTestId('step')).toHaveCount(2)
  await expect(page.getByTestId('step').nth(1)).toContainText('verified by a separate read')
  const t = await traces(page)
  expect(t.map((x) => x.steps[0]?.outcome)).toEqual(['written', 'replayed'])
})

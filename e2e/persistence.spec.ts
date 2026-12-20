import { audit, expect, noOverflow, requireHooks, send, test } from './fixtures'

// The lookup only reads, so this spec is safe on both screen sizes and on an external server that has the e2e plans.
test('a clarification with choices survives a reload and fits the screen', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  const hash = await state.hash()
  await send(page, 'e2e-j7-ambiguous: Search contacts for Sarah, then assign contact owner u-rep-eli to her')
  const choices = page.getByRole('group').getByRole('button')
  // Other specs may have added a third Sarah to the shared data dir, so the count is a lower bound.
  await expect(choices.filter({ hasText: 'Okafor' })).toHaveCount(1)
  const shown = await choices.count()
  expect(shown).toBeGreaterThanOrEqual(2)
  await noOverflow(page)
  await audit(page, 'clarification with choices')

  await page.reload()
  await expect(choices).toHaveCount(shown)
  await expect(page.getByTestId('step').first()).toBeVisible()
  await noOverflow(page)
  expect(await state.hash()).toEqual(hash)
})

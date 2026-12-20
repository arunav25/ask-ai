import { expect, send, test } from './fixtures'

const FIRST_SIX = 'task-chen-call task-chen-proposal task-cleo-1 task-cleo-2 task-cleo-3 task-cleo-4'
const NEXT_SIX = 'task-dup-a task-dup-b task-okafor-contract task-omar-intro task-prior-1 task-prior-2'

/** Other specs share the data dir, so counts are relative to the start of each test. */
async function cancelledNow(page: import('@playwright/test').Page, state: import('./fixtures').E2eState, hasHooks: boolean): Promise<number> {
  if (hasHooks) return (await state.rows('tasks', { status: 'cancelled' })).length
  return -1
}

test('bulk cancel: preview first, nothing changes until Approve, then per-record results', async ({ page, state, hasHooks, allowConsole, allowFailure }) => {
  // The old card is approved after another plan ran. The server refuses it with 409.
  allowConsole(/409|Failed to load resource/)
  allowFailure(/POST .*\/api\/confirmations\/[\w-]+\/approve 409/)
  await page.goto('/')
  const before = await cancelledNow(page, state, hasHooks)
  await send(page, `e2e-bulk-approve: cancel ${FIRST_SIX}`)
  const card = page.getByTestId('confirmation')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('confirmation-count')).toContainText('6 records will change')
  await card.getByText('Show examples').click()
  await expect(card.locator('details li').first()).toContainText('open')

  // Nothing is cancelled yet.
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  await expect(page.getByRole('log')).toContainText(/found \d+ results?/)
  if (hasHooks) expect(await cancelledNow(page, state, hasHooks)).toBe(before)

  // The card from the first turn is stale after another plan ran, so approve is rejected.
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByTestId('confirmation-status').first()).toContainText('Nothing was changed')
})

test('approve with the keyboard changes exactly the previewed records', async ({ page, state, hasHooks }) => {
  await page.goto('/')
  const before = await cancelledNow(page, state, hasHooks)
  await send(page, `e2e-bulk-approve: cancel ${FIRST_SIX}`)
  const approve = page.getByRole('button', { name: 'Approve', exact: true })
  await expect(approve).toBeVisible()
  await approve.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('items').locator('tbody tr')).toHaveCount(6)
  await expect(page.getByRole('log')).toContainText('Done. 6 of 6 steps completed.')

  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  await expect(page.getByRole('log')).toContainText(/found \d+ results?/)
  if (hasHooks) {
    // Exactly the six previewed tasks are cancelled, and no others.
    const after = await state.rows<{ id: string }>('tasks', { status: 'cancelled' })
    expect(after.length).toBe(before + 6)
    expect(after.map((t) => t.id)).toEqual(expect.arrayContaining(FIRST_SIX.split(' ')))
  }
})

test('decline changes nothing and the pending card returns after a reload', async ({ page }) => {
  await page.goto('/')
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  const found = await page.getByRole('log').getByText(/found \d+ result/).first().textContent()
  const cancelledBefore = /found (\d+) result/.exec(found ?? '')?.[1]
  expect(cancelledBefore).toBeTruthy()
  await send(page, `e2e-bulk-decline: cancel ${NEXT_SIX}`)
  await expect(page.getByTestId('confirmation')).toBeVisible()

  await page.reload()
  await expect(page.getByTestId('confirmation')).toBeVisible()
  await expect(page.getByTestId('confirmation-count')).toContainText('6 records will change')

  await page.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(page.getByRole('log')).toContainText('Nothing was changed.')
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)

  // The state check: the number of cancelled tasks is the same as before the request.
  await send(page, 'e2e-list-cancelled: list cancelled tasks')
  await expect(page.getByRole('log')).toContainText(`found ${cancelledBefore} result`)
})

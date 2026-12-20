import { audit, expect, noOverflow, send, test } from './fixtures'

// Each project uses its own six contacts, so the two runs never share a record. The e2e server makes one contact per set fail
// its owner change on every attempt of the first run (see server/src/e2e/main.ts).
const SETS = {
  desktop: { trigger: 'e2e-recover-a', ids: 'contact-comm-ava contact-comm-ben contact-comm-bounce contact-comm-noemail contact-comm-nophone contact-comm-optout-email' },
  mobile: { trigger: 'e2e-recover-b', ids: 'contact-cust-d14 contact-cust-d15 contact-cust-d16 contact-cust-d16-draft contact-cust-d16-paid contact-cust-d16-void' },
} as const

test('a partly failed batch shows exact counts, and Retry failed finishes only the failed step', async ({ page }, info) => {
  const set = SETS[info.project.name as keyof typeof SETS]
  await page.goto('/')
  await send(page, `${set.trigger}: assign contact owner u-rep-eli to ${set.ids}`)
  await expect(page.getByTestId('confirmation-count')).toContainText('6 records will change')
  await page.getByRole('button', { name: 'Approve', exact: true }).click()

  // 5 of 6 finished. The report says so, lists the reason and offers a retry of that one step.
  await expect(page.getByTestId('counts').last()).toHaveText('5 done, 1 failed, 0 not run, 0 pending')
  await expect(page.getByTestId('partial')).toContainText('5 steps finished and 1 failed')
  await expect(page.getByTestId('partial')).toContainText('Use "Retry failed"')
  const retry = page.getByRole('button', { name: 'Retry failed (1)' })
  await expect(retry).toBeVisible()
  await audit(page, 'partial recovery card')
  await noOverflow(page)

  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('counts').last()).toHaveText('6 done, 0 failed, 0 not run, 0 pending')
  await expect(page.getByRole('log')).toContainText('Done. 6 of 6 steps completed.')
  // The finished card no longer offers a retry, and the old one is gone too.
  await expect(page.getByRole('button', { name: /Retry failed/ })).toHaveCount(0)
})

import { J4 } from './journeys'
import { expect, expectBudgets, requireHooks, send, test, traces } from './fixtures'

interface Task {
  lead_id: string
  due_date: string | null
  idempotency_key: string | null
}
const NON_FACEBOOK = J4.eligible.filter((id) => !J4.facebook.includes(id))

test('J2: a vague goal becomes one question, a concrete proposal and then only the approved tasks', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  const before = await state.hash()

  await send(page, 'e2e-j2-vague: I keep forgetting to search my leads and follow up with them.')
  await expect(page.getByRole('log')).toContainText('Which leads should I follow up with, and when should the tasks be due?')
  await expect(page.getByTestId('step')).toHaveCount(0)
  expect(await state.hash()).toEqual(before)

  // The proposal is a read. It lists the audience and writes nothing.
  await send(page, 'e2e-j2-answer: Search the leads created last week that went quiet for 3 days.')
  await expect(page.getByRole('log')).toContainText('found 7 results')
  expect(await state.hash()).toEqual(before)

  const wantedKey = (id: string): string => `e2e-j2-${id}`
  await send(page, 'e2e-j2-approve: Yes, create those tasks due tomorrow, but skip the Facebook ones. Create task for lead-j4-edge-start lead-j4-outbound-only-1 lead-j4-outbound-only-2 lead-j4-inbound-before-1 lead-j4-never-1 lead-j4-never-2 lead-j4-never-3-fb.')
  await expect.poll(async () => (await state.rows<Task>('tasks', { lead_id: J4.eligible.join(',') })).filter((t) => t.idempotency_key?.startsWith('e2e-j2-')).length).toBe(NON_FACEBOOK.length)
  const tasks = (await state.rows<Task>('tasks', { lead_id: J4.eligible.join(',') })).filter((t) => t.idempotency_key?.startsWith('e2e-j2-'))
  expect(tasks.map((t) => t.idempotency_key).sort()).toEqual(NON_FACEBOOK.map(wantedKey).sort())
  expect(tasks.every((t) => t.due_date === '2026-01-06')).toBe(true)
  // This run made no task for a Facebook lead. Seed tasks from earlier runs stay as they are.
  expect((await state.rows<Task>('tasks', { lead_id: J4.facebook.join(',') })).filter((t) => t.idempotency_key?.startsWith('e2e-j2-'))).toEqual([])
  expectBudgets(await traces(page))
})

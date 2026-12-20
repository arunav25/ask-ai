import { J4, ask } from './journeys'
import { approve, expect, expectBudgets, requireHooks, send, test, traces, type E2eState } from './fixtures'

// J4 and J5 plan over the same seed leads, and an approved run gives those leads an owner.
// J5 therefore runs first and only previews and declines. J4 then approves the run.
test.describe.configure({ mode: 'serial' })

interface Task {
  id: string
  lead_id: string
  owner_id: string | null
  status: string
  due_date: string | null
  idempotency_key: string | null
}
const runTasks = async (state: E2eState): Promise<Task[]> => (await state.rows<Task>('tasks', { lead_id: J4.eligible.join(',') })).filter((t) => t.idempotency_key?.startsWith('fu-'))

test('J5: a follow-up revises the pending plan, keeps the earlier exclusion and retires the old card', async ({ page, state, hasHooks, allowConsole, allowFailure }) => {
  requireHooks(hasHooks)
  // The stale card is refused by the server on purpose.
  allowConsole(/409|Failed to load resource/)
  allowFailure(/POST .*\/api\/confirmations\/[\w-]+\/approve 409/)
  await page.goto('/')
  await send(page, "e2e-j5-look: Look at last week's leads and the team workload of the sales reps.")
  await expect(page.getByTestId('step')).toHaveCount(2)
  const before = await state.hash()

  // The first plan leaves one lead out at the user's request.
  const kept = J4.eligible.filter((id) => id !== J4.j5Dropped)
  await send(page, `e2e-j5-first: Assign last week's leads that have not replied to available reps and create tasks, but not ${J4.j5Dropped}.`)
  await expect(page.getByTestId('confirmation-count')).toContainText(`${kept.length} records will change`)
  const oldCard = page.getByTestId('confirmation').first()

  // The follow-up asks for a due date. The planner does not repeat the exclusion. The saved plan keeps it.
  await send(page, 'e2e-j5-due: Make the tasks due tomorrow.')
  await expect(page.getByTestId('confirmation-count').last()).toContainText(`${kept.length} records will change`)
  expect(await state.hash()).toEqual(before)

  // The first card is stale. Approving it changes nothing.
  await oldCard.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByTestId('confirmation-status').first()).toContainText('Nothing was changed')
  expect(await state.hash()).toEqual(before)

  // Declining the revised card leaves every table as it was.
  await page.getByRole('button', { name: 'Decline', exact: true }).last().click()
  await expect(page.getByRole('log')).toContainText('Nothing was changed.')
  expect(await state.hash()).toEqual(before)
  expect(await runTasks(state)).toEqual([])
  expectBudgets(await traces(page))
})

test('J4: eligible leads get an owner and a linked task, and nobody else is touched', async ({ page, state, hasHooks }) => {
  requireHooks(hasHooks)
  await page.goto('/')
  await send(page, ask.j4Look)
  await expect(page.getByTestId('step')).toHaveCount(2)

  const guardedLeads = await state.rows('leads', { id: J4.protected.join(',') })
  expect(guardedLeads).toHaveLength(J4.protected.length)
  const before = await state.hash()

  await send(page, ask.j4Assign)
  await expect(page.getByTestId('confirmation')).toBeVisible()
  // One fan-out step covers one owner and one task per eligible lead.
  await expect(page.getByTestId('confirmation-count')).toContainText(`${J4.eligible.length} records will change`)
  expect(await state.hash()).toEqual(before)

  await approve(page)
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)

  await expect.poll(async () => (await runTasks(state)).length).toBe(J4.eligible.length)
  const tasks = await runTasks(state)
  expect(tasks.map((t) => t.lead_id).sort()).toEqual([...J4.eligible].sort())
  const leads = await state.rows<{ id: string; owner_id: string | null }>('leads', { id: J4.eligible.join(',') })
  for (const task of tasks) {
    // Every task is linked to its lead and carries the same owner as the lead.
    expect(task.owner_id).toBeTruthy()
    expect(leads.find((l) => l.id === task.lead_id)?.owner_id).toBe(task.owner_id)
    expect(task.status).toBe('open')
    expect(J4.noWork).not.toContain(task.owner_id)
  }
  // Replied, booked and out-of-window leads have no new task and keep their rows.
  expect(await state.rows('tasks', { lead_id: J4.protected.join(',') })).toEqual([])
  expect(await state.rows('leads', { id: J4.protected.join(',') })).toEqual(guardedLeads)

  expectBudgets(await traces(page))
})

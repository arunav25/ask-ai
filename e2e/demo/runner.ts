import type { Page } from '@playwright/test'
import { expect, send, traces, type E2eState, type StateHash } from '../fixtures'
import { BENCH_ROUTE, type DemoStep, type StateCheck } from './script'

export type Mutation = 'prompt' | 'marker' | 'count'

/** Target of each self-test mutation. All are read-only steps. */
const TARGET: Record<Mutation, string> = { prompt: 's3.look', marker: 's2.vague', count: 's3.assign-preview' }

/** The divergence self-test: alters one step of a copy, so the run must fail on that step. */
export function applyMutation(steps: readonly DemoStep[], m: Mutation | undefined): DemoStep[] {
  return steps.map((s) => {
    if (!m || s.id !== TARGET[m]) return s
    if (m === 'prompt') return { ...s, prompt: s.prompt?.replace('e2e-j4-look: ', '') }
    if (m === 'marker') return { ...s, log: ['This sentence is not on the screen.'] }
    return { ...s, confirmation: '99 records will change' }
  })
}

/** Optional pacing for the recorder. The check run passes none, so it stays fast. */
export interface Pace {
  /** Enters the prompt in the message box (the runner clicks Send afterwards). */
  type(page: Page, text: string): Promise<void>
  /** Called before the step acts, for example to show its caption. */
  before(step: DemoStep): Promise<void>
  /** Called after the step passed its checks, so a viewer can read the result. */
  hold(step: DemoStep): Promise<void>
}

export interface Mem {
  snapshot?: StateHash
  sarahChen?: unknown
}

async function check(ctx: { state: E2eState }, c: StateCheck, mem: Mem): Promise<void> {
  const { state } = ctx
  switch (c.kind) {
    case 'snapshot':
      mem.snapshot = await state.hash()
      if (!mem.sarahChen) mem.sarahChen = (await state.rows('contacts', { id: 'contact-sarah-chen' }))[0]
      return
    case 'hash-unchanged':
      expect(await state.hash(), 'no row changed').toEqual(mem.snapshot)
      return
    case 'contacts':
      await expect.poll(async () => (await state.rows('contacts', { email: c.email })).length).toBe(c.count)
      return
    case 'run-tasks': {
      interface Task { lead_id: string; owner_id: string | null; due_date: string | null; idempotency_key: string | null }
      const all = (): Promise<Task[]> => state.rows<Task>('tasks', { lead_id: [...c.leadIds, c.excluded].join(',') })
      await expect.poll(async () => (await all()).filter((t) => t.idempotency_key?.startsWith('fu-')).length).toBe(c.leadIds.length)
      const tasks = (await all()).filter((t) => t.idempotency_key?.startsWith('fu-'))
      expect(tasks.map((t) => t.lead_id).sort(), 'one task per kept lead').toEqual([...c.leadIds].sort())
      expect(tasks.every((t) => t.due_date === c.dueDate), `all due ${c.dueDate}`).toBe(true)
      expect(tasks.some((t) => t.lead_id === c.excluded), 'excluded lead has no task').toBe(false)
      const leads = await state.rows<{ id: string; owner_id: string | null }>('leads', { id: c.leadIds.join(',') })
      for (const t of tasks) expect(leads.find((l) => l.id === t.lead_id)?.owner_id).toBe(t.owner_id)
      return
    }
    case 'owner':
      await expect.poll(async () => ((await state.rows<{ owner_id: string | null }>('contacts', { id: c.contactId }))[0])?.owner_id).toBe(c.ownerId)
      expect((await state.rows('contacts', { id: 'contact-sarah-chen' }))[0], 'the other Sarah is unchanged').toEqual(mem.sarahChen)
  }
}

/** Runs one step. Every failure message starts with `DEMO STEP <id>:` so the check script can name the step. */
export async function runStep(ctx: { page: Page; state: E2eState; pace?: Pace }, step: DemoStep, mem: Mem): Promise<void> {
  const { page, pace } = ctx
  try {
    const hasConversation = !step.newChat && page.url() !== 'about:blank'
    const turnsBefore = hasConversation ? (await traces(page)).length : 0
    if (step.newChat) {
      if (page.url() === 'about:blank') await page.goto('/')
      else await page.getByRole('button', { name: 'New chat' }).click()
    }
    await pace?.before(step)
    if (step.prompt) {
      if (pace) {
        await pace.type(page, step.prompt)
        await page.getByRole('button', { name: 'Send' }).click()
      } else await send(page, step.prompt)
    }
    if (step.click) {
      const btn = page.getByRole('button', { name: step.click.name, exact: step.click.exact })
      await (step.click.nth === 'first' ? btn.first() : step.click.nth === 'last' ? btn.last() : btn).click()
    }
    const log = page.getByRole('log')
    for (const t of step.log ?? []) await expect(log).toContainText(t, { timeout: 5000 })
    if (step.steps !== undefined) await expect(page.getByTestId('step')).toHaveCount(step.steps, { timeout: 5000 })
    if (step.stepContains) await expect(page.getByTestId('step').first()).toContainText(step.stepContains, { timeout: 5000 })
    if (step.confirmation) await expect(page.getByTestId('confirmation-count').last()).toContainText(step.confirmation, { timeout: 5000 })
    for (const c of step.choices ?? []) await expect(page.getByRole('group').getByRole('button').filter({ hasText: c }).first()).toBeVisible({ timeout: 5000 })
    for (const c of step.state) await check(ctx, c, mem)
    await pace?.hold(step)
    // Turns that this step added. Each stays within the step's planner budget (0 means the step must not call the planner).
    for (const t of (await traces(page)).slice(turnsBefore)) expect(t.planner.calls, 'planner calls per turn').toBeLessThanOrEqual(step.maxPlannerCalls)
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n').slice(0, 6).join(' | ') : String(e)
    throw new Error(`DEMO STEP ${step.id}: ${msg}`)
  }
}

/** Segment 6: the benchmark page with its mock label and the three result tables. */
export async function runBench(page: Page): Promise<void> {
  try {
    await page.goto(BENCH_ROUTE)
    await expect(page.getByTestId('bench-banner')).toHaveText('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    await expect(page.getByTestId('bench-latency')).toBeVisible()
    await expect(page.getByTestId('bench-spend')).toBeVisible()
    await expect(page.getByTestId('bench-quality')).toBeVisible()
  } catch (e) {
    throw new Error(`DEMO STEP s6.bench: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
  }
}

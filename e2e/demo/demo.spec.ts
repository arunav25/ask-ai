import { expect, test } from '../fixtures'
import { applyMutation, runStep, type Mem, type Mutation } from './runner'
import { BENCH_ROUTE, STEPS } from './script'

// One serial run of the whole demo on a fresh seed. DEMO_MUTATE alters one step to prove that divergence fails the run.
test('demo script: every step of docs/DEMO.md reproduces on a fresh seed', async ({ page, state, allowConsole, allowFailure }) => {
  // The stale card is refused by the server on purpose (step s4.stale).
  allowConsole(/409|Failed to load resource/)
  allowFailure(/POST .*\/api\/confirmations\/[\w-]+\/approve 409/)
  const mutation = process.env.DEMO_MUTATE as Mutation | undefined
  const mem: Mem = {}
  for (const step of applyMutation(STEPS, mutation)) {
    await test.step(step.id, () => runStep({ page, state }, step, mem))
  }
  await test.step('s6.bench', async () => {
    try {
      await page.goto(BENCH_ROUTE)
      await expect(page.getByTestId('bench-banner')).toHaveText('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
      await expect(page.getByTestId('bench-latency')).toBeVisible()
      await expect(page.getByTestId('bench-spend')).toBeVisible()
      await expect(page.getByTestId('bench-quality')).toBeVisible()
    } catch (e) {
      throw new Error(`DEMO STEP s6.bench: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
    }
  })
})

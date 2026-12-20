import { test } from '../fixtures'
import { applyMutation, runBench, runStep, type Mem, type Mutation } from './runner'
import { STEPS } from './script'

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
  await test.step('s6.bench', () => runBench(page))
})

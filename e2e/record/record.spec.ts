/* eslint-disable no-restricted-properties -- a recording needs real pauses so that a viewer can read */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { benchFigures } from '../../scripts/demo/figures.mjs'
import { expect, test } from '../fixtures'
import { runBench, runStep, type Mem, type Pace } from '../demo/runner'
import { SLOTS, STEPS, type DemoStep, type Slot } from '../demo/script'
import { captionText, setCaption } from './caption'
import { SLOT_TITLES } from './captions'

// Records the six segments of docs/DEMO.md. scripts/demo/record.mjs starts the server and reads the files this test writes.
// ASK_AI_RECORD_SMOKE=1 runs segment 1 only, without pacing.
const report = JSON.parse(readFileSync('docs/evidence/bench/report.json', 'utf8'))
const OUT = process.env.ASK_AI_RECORD_OUT ?? 'demo-out'
const smoke = process.env.ASK_AI_RECORD_SMOKE === '1'
const TYPE_DELAY_MS = 45
const mmss = (ms: number): string => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
const seconds = (t: string): number => {
  const [m, s] = t.split(':').map(Number)
  return ((m ?? 0) * 60 + (s ?? 0)) * 1000
}

interface Chapter {
  id: Slot['id']
  title: string
  startMs: number
  narration: string
}

test('record the demo: six segments with captions', async ({ page, state, allowConsole, allowFailure }) => {
  // The stale card is refused by the server on purpose (step s4.stale).
  allowConsole(/409|Failed to load resource/)
  allowFailure(/POST .*\/api\/confirmations\/[\w-]+\/approve 409/)
  mkdirSync(OUT, { recursive: true })
  const t0 = Date.now()
  const elapsed = (): number => Date.now() - t0
  const wait = (ms: number): Promise<void> => (smoke || ms <= 0 ? Promise.resolve() : page.waitForTimeout(ms))
  const slots = smoke ? SLOTS.slice(0, 1) : SLOTS
  const chapters: Chapter[] = []
  const slotOf = (id: Slot['id']): Slot => SLOTS.find((s) => s.id === id) as Slot

  const pace: Pace = {
    type: (p, text) => p.getByLabel('Message').pressSequentially(text, { delay: smoke ? 0 : TYPE_DELAY_MS }),
    before: async (step) => {
      const slot = slotOf(step.slot)
      if (!chapters.some((c) => c.id === slot.id)) {
        await wait(seconds(slot.start) - elapsed())
        chapters.push({ id: slot.id, title: SLOT_TITLES[slot.id], startMs: elapsed(), narration: '' })
      }
      await setCaption(page, { title: SLOT_TITLES[step.slot], lines: [step.say] })
      const ch = chapters[chapters.length - 1] as Chapter
      ch.narration = `${ch.narration} ${step.say}`.trim()
      await wait(1500)
    },
    hold: async (step) => {
      // Spread the rest of the slot over the steps that remain, so each result stays readable and the slot ends on the timing table.
      const left = STEPS.filter((s) => s.slot === step.slot).length - (STEPS.filter((s) => s.slot === step.slot).indexOf(step) + 1)
      const remaining = seconds(slotOf(step.slot).end) - elapsed()
      await wait(left === 0 ? Math.max(3000, remaining) : Math.max(3000, remaining / (left + 1) - 4000))
    },
  }

  const mem: Mem = {}
  const steps: readonly DemoStep[] = smoke ? STEPS.filter((s) => s.slot === 's1') : STEPS
  for (const step of steps) {
    await test.step(step.id, () => runStep({ page, state, pace }, step, mem))
    const text = await captionText(page)
    expect(text, `DEMO STEP ${step.id}: caption`).toContain(SLOT_TITLES[step.slot])
  }

  if (!smoke) {
    const slot = slotOf('s6')
    await wait(seconds(slot.start) - elapsed())
    await runBench(page)
    const fig = benchFigures(report)
    const [tokens, cost, success, latency] = fig.map((f) => `${f.label}: ${f.text}`)
    const q = report.mock.paths
    const drop = ((q.baseline.quality.taskSuccess.value - q.improved.quality.taskSuccess.value) * 100).toFixed(1)
    const limitation = `Limitation: the improved path is slower on mock compute and ${drop} points lower on task success. Live results are unmeasured.`
    const label = report.label
    const title = SLOT_TITLES.s6
    chapters.push({ id: 's6', title, startMs: elapsed(), narration: `${label}. ${limitation}` })
    await setCaption(page, { title, lines: [label, `${tokens}. ${cost}.`, `${success}. ${latency}.`, limitation] })
    const text = await captionText(page)
    for (const must of [label, 'Limitation:', 'unmeasured']) expect(text, `DEMO STEP s6.bench: caption has "${must}"`).toContain(must)
    // Scroll through the three tables while the figures stay on screen.
    const dwell = Math.max(0, seconds(slot.end) - elapsed())
    for (const id of ['bench-latency', 'bench-spend', 'bench-quality']) {
      await page.getByTestId(id).scrollIntoViewIfNeeded()
      await wait(dwell / 3)
    }
  } else await wait(1000)
  expect(chapters.map((c) => c.id), 'captions for every recorded segment').toEqual(slots.map((s) => s.id))

  const durationMs = elapsed()
  await page.close()
  await page.video()?.saveAs(join(OUT, 'ask-ai-demo.webm'))
  writeFileSync(join(OUT, 'timing.json'), JSON.stringify({ elapsedMs: durationMs, chapters }, null, 2))
  writeFileSync(
    join(OUT, 'chapters.md'),
    ['# Chapters', '', 'Start times are measured from the first frame of the recording.', '', ...chapters.map((c) => `- ${mmss(c.startMs)} ${c.title}`), ''].join('\n'),
  )
})

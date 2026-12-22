import { benchFigures } from '../../scripts/demo/figures.mjs'
import type { Slot } from '../demo/script'

export interface BenchReport {
  label: string
  mock: { paths: { baseline: { quality: { taskSuccess: { value: number } } }; improved: { quality: { taskSuccess: { value: number } } } } }
}

/** Segment titles for the caption bar. The "what to notice" line of each step is its `say` text in e2e/demo/script.ts. */
export const SLOT_TITLES: Record<Slot['id'], string> = {
  s1: '1 · Create a contact: the write is verified by a separate read',
  s2: '2 · Indirect goal: the assistant asks about scope and writes nothing',
  s3: '3 · Confirmation: nothing is written until you approve',
  s4: '4 · Refine the plan: a stale card is refused, the revised card applies once',
  s5: '5 · Ambiguous contact: the assistant asks which one before it writes',
  s6: '6 · Benchmark: mock figures, baseline against improved',
}

/** The limitation that docs/DEMO.md asks segment 6 to show. The point drop comes from the report. */
export function limitationFor(report: BenchReport): string {
  const q = report.mock.paths
  const drop = ((q.baseline.quality.taskSuccess.value - q.improved.quality.taskSuccess.value) * 100).toFixed(1)
  const success = Number(drop) > 0 ? `${drop} points lower on task success` : 'equal on task success'
  return `Limitation: the improved path is slower on mock compute and ${success}. These are mock figures; live runs are on the Live tab.`
}

/** Caption lines of segment 6: the mock label, the four figures of docs/DEMO.md and the limitation. */
export function benchCaption(report: BenchReport): { label: string; figures: string[]; limitation: string; lines: string[] } {
  const figures = benchFigures(report).map((f) => `${f.label}: ${f.text}`)
  const limitation = limitationFor(report)
  return { label: report.label, figures, limitation, lines: [report.label, `${figures[0]}. ${figures[1]}.`, `${figures[2]}. ${figures[3]}.`, limitation] }
}

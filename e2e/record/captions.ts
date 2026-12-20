import type { Slot } from '../demo/script'

/** Segment titles for the caption bar. The "what to notice" line of each step is its `say` text in e2e/demo/script.ts. */
export const SLOT_TITLES: Record<Slot['id'], string> = {
  s1: '1 · Create a contact: the write is verified by a separate read',
  s2: '2 · Indirect goal: the assistant asks about scope and writes nothing',
  s3: '3 · Confirmation: nothing is written until you approve',
  s4: '4 · Refine the plan: a stale card is refused, the revised card applies once',
  s5: '5 · Ambiguous contact: the assistant asks which one before it writes',
  s6: '6 · Benchmark: mock figures, baseline against improved',
}

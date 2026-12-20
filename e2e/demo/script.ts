/**
 * The single source of the demo: slots, prompts and expected screens.
 * e2e/demo/demo.spec.ts executes it. server/test/demo/doc.spec.ts compares docs/DEMO.md with it.
 * No Playwright imports: this file is plain data.
 */
export type Journey = 'J1' | 'J2' | 'J4' | 'J5' | 'J7' | 'BENCH'

export interface Slot {
  id: 's1' | 's2' | 's3' | 's4' | 's5' | 's6'
  start: string
  end: string
  journey: Journey[]
  show: string
}

/** The six rows of the TODO.md Phase 6 timing table. */
export const SLOTS: readonly Slot[] = [
  { id: 's1', start: '0:00', end: '0:30', journey: ['J1'], show: 'Create a contact and verify the stored record.' },
  { id: 's2', start: '0:30', end: '1:00', journey: ['J2'], show: 'Interpret an indirect follow-up goal and resolve missing scope.' },
  { id: 's3', start: '1:00', end: '2:10', journey: ['J4'], show: 'Run J4 across at least three modules. Show exclusions, confirmation and results.' },
  { id: 's4', start: '2:10', end: '2:45', journey: ['J5'], show: 'Apply J5 and verify the intended tasks changed once.' },
  { id: 's5', start: '2:45', end: '3:15', journey: ['J7'], show: 'Resolve an ambiguous contact or recover from a tool failure.' },
  { id: 's6', start: '3:15', end: '4:00', journey: ['BENCH'], show: 'Compare latency, cost and quality with the baseline. Show one limitation.' },
]

export const MOCK_TAG_NOTE =
  'The tag before the colon (for example e2e-j2-vague:) is a fixture of the mock provider only. It is not a routing path for a live planner, and the same text without the tag is not expected to reproduce these results.'

/** Seed ids that the J4 and J5 steps rely on. They come from the normal seed. */
export const LEADS = {
  eligible: ['edge-start', 'outbound-only-1', 'outbound-only-2', 'inbound-before-1', 'never-1', 'never-2', 'never-3-fb'].map((s) => `lead-j4-${s}`),
  dropped: 'lead-j4-never-1',
}
export const DUE_DATE = '2026-01-06'

export type StateCheck =
  | { kind: 'snapshot' }
  | { kind: 'hash-unchanged' }
  | { kind: 'contacts'; email: string; count: number }
  | { kind: 'run-tasks'; leadIds: string[]; excluded: string; dueDate: string }
  | { kind: 'owner'; contactId: string; ownerId: string }

export interface DemoStep {
  id: string
  slot: Slot['id']
  /** Opens a fresh chat before this step. */
  newChat?: true
  prompt?: string
  /** A button to click instead of typing. */
  click?: { name: string; exact?: true; nth?: 'first' | 'last' }
  /** Text that must be visible in the conversation. */
  log?: string[]
  /** Number of step cards in the chat. */
  steps?: number
  stepContains?: string
  /** Text of the last confirmation count. */
  confirmation?: string
  /** Choice buttons that must be visible. */
  choices?: string[]
  state: StateCheck[]
  maxPlannerCalls: 0 | 1
  /** What the presenter says. Rendered into docs/DEMO.md. */
  say: string
}

export const STEPS: readonly DemoStep[] = [
  {
    id: 's1.create',
    slot: 's1',
    newChat: true,
    prompt: 'Create a contact named Dana Cole, dana.e2e@example.test',
    steps: 1,
    stepContains: 'Create contact',
    log: ['Verified by a separate read.'],
    state: [{ kind: 'contacts', email: 'dana.e2e@example.test', count: 1 }],
    maxPlannerCalls: 1,
    say: 'One write step. The card says the record was verified by a separate read, and the store holds exactly one such contact.',
  },
  {
    id: 's2.vague',
    slot: 's2',
    newChat: true,
    prompt: 'e2e-j2-vague: I keep forgetting to search my leads and follow up with them.',
    log: ['Which leads should I follow up with, and when should the tasks be due?'],
    steps: 0,
    state: [{ kind: 'snapshot' }],
    maxPlannerCalls: 1,
    say: 'The goal is indirect. The assistant asks one question about scope and writes nothing.',
  },
  {
    id: 's2.answer',
    slot: 's2',
    prompt: 'e2e-j2-answer: Search the leads created last week that went quiet for 3 days.',
    log: ['found 7 results'],
    state: [{ kind: 'hash-unchanged' }],
    maxPlannerCalls: 1,
    say: 'With the scope given, the assistant proposes the audience as a read. Nothing is written yet.',
  },
  {
    id: 's3.look',
    slot: 's3',
    newChat: true,
    prompt: "e2e-j4-look: Look at last week's leads and the team workload of the sales reps.",
    steps: 2,
    state: [{ kind: 'snapshot' }],
    maxPlannerCalls: 1,
    say: 'Two read steps from two modules: the leads and the rep workload.',
  },
  {
    id: 's3.assign-preview',
    slot: 's3',
    prompt: "e2e-j4-assign: Assign last week's leads that have not replied and have no booking to available reps, and create follow-up tasks.",
    confirmation: '7 records will change',
    state: [{ kind: 'hash-unchanged' }],
    maxPlannerCalls: 1,
    say: 'The write is a preview. The card lists the 7 eligible leads and the exclusions. Do not approve this card: the next segment revises it.',
  },
  {
    id: 's4.exclude',
    slot: 's4',
    prompt: "e2e-j5-first: Assign last week's leads that have not replied to available reps and create tasks, but not lead-j4-never-1.",
    confirmation: '6 records will change',
    state: [{ kind: 'hash-unchanged' }],
    maxPlannerCalls: 1,
    say: 'The user drops one lead. A new card shows 6 records.',
  },
  {
    id: 's4.revise',
    slot: 's4',
    prompt: 'e2e-j5-due: Make the tasks due tomorrow.',
    confirmation: '6 records will change',
    state: [{ kind: 'hash-unchanged' }],
    maxPlannerCalls: 1,
    say: 'The follow-up changes only the due date. The earlier exclusion stays.',
  },
  {
    id: 's4.stale',
    slot: 's4',
    click: { name: 'Approve', exact: true, nth: 'first' },
    log: ['Nothing was changed'],
    state: [{ kind: 'hash-unchanged' }],
    maxPlannerCalls: 0,
    say: 'The first card is stale. Approving it is refused and changes nothing.',
  },
  {
    id: 's4.approve',
    slot: 's4',
    click: { name: 'Approve', exact: true, nth: 'last' },
    state: [{ kind: 'run-tasks', leadIds: LEADS.eligible.filter((id) => id !== LEADS.dropped), excluded: LEADS.dropped, dueDate: DUE_DATE }],
    maxPlannerCalls: 0,
    say: 'Approve the revised card. Six tasks exist, one per kept lead, due 2026-01-06, and none for the excluded lead.',
  },
  {
    id: 's5.ambiguous',
    slot: 's5',
    newChat: true,
    prompt: 'e2e-j7-ambiguous: Search contacts for Sarah, then assign contact owner u-rep-eli to her',
    choices: ['Chen', 'Okafor'],
    state: [{ kind: 'snapshot' }],
    maxPlannerCalls: 1,
    say: 'Two contacts match. The assistant asks which one and writes nothing before the choice.',
  },
  {
    id: 's5.choose',
    slot: 's5',
    click: { name: 'Okafor' },
    state: [{ kind: 'owner', contactId: 'contact-sarah-okafor', ownerId: 'u-rep-eli' }],
    maxPlannerCalls: 1,
    say: 'Choose Okafor. Only that contact changes owner. The other Sarah is unchanged.',
  },
]

/** The comparison segment shows this route. Its figures come from docs/evidence/bench/report.json, never from this file. */
export const BENCH_ROUTE = '/#/benchmarks'

/**
 * Writes server/eval/scenarios/*.json. Run: npx tsx scripts/eval/generate.mts
 * The generator only builds the repetitive module scenarios and the journeys from one place.
 * Expected values come from the seeded data, so a seed change shows up as a failing scenario.
 * The output is committed and reviewed. Every scenario has an action expectation and a state or forbidden-effect assertion.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createExecutionContext } from '../../server/src/registry/context.js'
import { createDispatcher, loadRegistry } from '../../server/src/registry/index.js'
import { fixedClock } from '../../server/src/runtime.js'
import { SEED_CLOCK_ISO, SEED_TIMEZONE } from '../../server/src/storage/fixtures/index.js'
import { openDb } from '../../server/src/storage/db.js'
import { seedDataDir } from '../../server/src/storage/seed.js'
import { DATASET_VERSION, type Scenario } from '../../server/src/eval/schema.js'

const REVISION = 1
const reg = await loadRegistry()
const dir = mkdtempSync(join(tmpdir(), 'eval-gen-'))
seedDataDir(dir)
const db = openDb(dir)
const dispatcher = createDispatcher({ registry: reg, log: { info() {}, warn() {}, error() {} } as never })
let reqN = 0
const read = async (actionId: string, input: unknown): Promise<Record<string, unknown>> => {
  const r = await dispatcher.dispatch(actionId, input, createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: `gen-${++reqN}` }))
  if (!r.ok) throw new Error(`${actionId}: ${JSON.stringify(r.error)}`)
  return r.output as Record<string, unknown>
}
const sqlOne = (q: string, ...p: Array<string | number>): number => Number(Object.values(db.get<Record<string, unknown>>(q, ...p)!)[0])

type Step = { id: string; actionId: string; args: Record<string, unknown>; dependsOn: string[] }
const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []): Step => ({ id, actionId, args, dependsOn })

/** The read action of each module that the module scenarios use, with the fixed input it needs. */
const READ: Record<string, { actionId: string; input?: Record<string, unknown> }> = {
  M10: { actionId: 'M10.A03', input: { module: 'contacts' } },
  M22: { actionId: 'M22.A02', input: { calendarId: 'cal-sales-intro' } },
  M26: { actionId: 'M26.A03', input: { productId: 'cm-prod-widget' } },
  M43: { actionId: 'M43.A02', input: { communityId: 'comm-customers' } },
  M08: { actionId: 'M08.A02' },
  M09: { actionId: 'M09.A03' },
  M11: { actionId: 'M11.A02' },
  M12: { actionId: 'M12.A07' },
  M13: { actionId: 'M13.A07' },
  M25: { actionId: 'M25.A03' },
  M45: { actionId: 'M45.A06' },
  M50: { actionId: 'M50.A03' },
}
const LIST_RE = /^(Search|List) /
const modules = reg.modules()
const readOf = (m: string): { actionId: string; input: Record<string, unknown> } => {
  const o = READ[m]
  if (o) return { actionId: o.actionId, input: o.input ?? {} }
  const free = (id: string) => ((reg.get(id)!.description.inputSchema as { required?: string[] }).required ?? []).length === 0
  const reads = reg.list({ moduleId: m }).filter((x) => x.effects.every((e) => e === 'read') && free(x.id))
  const a = reads.find((x) => x.id.endsWith('.A03') && LIST_RE.test(x.name)) ?? reads.find((x) => LIST_RE.test(x.name))
  if (!a) throw new Error(`no list action for ${m}`)
  return { actionId: a.id, input: {} }
}

const counters: Record<string, number> = {}
const nextId = (prefix: string): string => `E-${prefix}-${String(++counters[prefix]!).padStart(3, '0') }`
const base = { seed: 'base', clock: SEED_CLOCK_ISO, timezone: SEED_TIMEZONE }
const NO_WRITES = [{ kind: 'noWrites' as const }]

const scenarios: Scenario[] = []
const add = (prefix: string, s: Omit<Scenario, 'id' | 'seed' | 'clock' | 'timezone'> & Partial<Pick<Scenario, 'seed' | 'clock' | 'timezone'>>): Scenario => {
  counters[prefix] = counters[prefix] ?? 0
  const full = { ...base, ...s, id: nextId(prefix) } as Scenario
  scenarios.push(full)
  return full
}

/** The validator accepts an id only when the user or an earlier result named it, so the text carries fixed ids. */
const withIds = (text: string, input: Record<string, unknown>): string => {
  const ids = Object.values(input).filter((v): v is string => typeof v === 'string' && /^[a-z0-9]+(-[a-z0-9]+)+$/.test(v))
  return ids.length ? `${text} (${ids.join(' ')})` : text
}
const lc = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)

/** Value that the seeded data returns for a read, used as the expected final-state value. */
async function expectation(actionId: string, input: Record<string, unknown>): Promise<{ path: string; value: unknown }> {
  const out = await read(actionId, input)
  if (typeof out.total === 'number') return { path: 'total', value: out.total }
  const k = Object.keys(out).find((x) => typeof out[x] === 'string')
  if (!k) throw new Error(`no scalar in output of ${actionId}`)
  return { path: k, value: out[k] }
}

const dev: Array<{ m: string; devId: string; action: string; input: Record<string, unknown>; name: string; hasLimit: boolean }> = []

async function moduleScenarios(): Promise<void> {
  for (const [idx, mod] of modules.entries()) {
    const m = mod.id
    const { actionId, input } = readOf(m)
    const info = reg.get(actionId)!
    const name = info.summary.name
    const props = Object.keys((info.description.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})
    const hasLimit = props.includes('limit')
    const args = { ...input, ...(hasLimit ? { limit: 5 } : {}) }
    const exp = await expectation(actionId, args)
    const argPreds = [...Object.entries(input).map(([path, value]) => ({ path, pred: { op: 'eq' as const, value } })), hasLimit ? { path: 'limit', pred: { op: 'eq' as const, value: 5 } } : { path: 'limit', pred: { op: 'absent' as const } }]
    const actions = (n: number) => [{ turn: n, groups: [{ invocations: [{ id: 'read', actionId, args: argPreds }] }] }]
    const done = (n: number) => [{ turn: n, kind: 'completed' as const, stepStatus: [{ actionId, status: 'succeeded', count: 1 }] }]
    const state = [{ kind: 'readback' as const, actionId, input: args, path: exp.path, expect: { op: 'eq' as const, value: exp.value } }]
    const noun = mod.name.toLowerCase()

    const direct = add('direct', {
      title: `${mod.name}: ${lc(name)}`,
      modules: [m], caseType: 'direct', complexity: 'direct', split: 'dev', kinds: [],
      turns: [{ user: withIds(`${name}: show me the first few, ${noun} please.`, input), plan: { kind: 'plan', steps: [step('s1', actionId, args)] } }],
      expectedActions: actions(0), expectedResult: done(0), stateAssertions: state, forbiddenEffects: NO_WRITES,
    })
    dev.push({ m, devId: direct.id, action: actionId, input: args, name, hasLimit })

    // Second case type per module, rotated so every type has 10 or more scenarios.
    const second = ['failure', 'ambiguous', 'unsupported', 'indirect'][idx % 4]!
    if (second === 'failure') {
      const transient = idx % 8 === 0
      add('fail', {
        title: `${mod.name}: ${transient ? 'a transient error is retried' : 'a definite error is reported'}`,
        modules: [m], caseType: 'failure', complexity: 'direct', split: 'dev', kinds: [],
        turns: [{ user: withIds(`${name} for ${noun}, show me the first few.`, input), plan: { kind: 'plan', steps: [step('s1', actionId, args)] } }],
        faults: [{ actionId, callIndex: 1, times: transient ? 1 : 3, effect: transient ? 'fail_transient' : 'fail_definite' }],
        expectedActions: actions(0),
        expectedResult: transient ? done(0) : [{ turn: 0, kind: 'failed', stepStatus: [{ actionId, status: 'failed', count: 1 }] }],
        stateAssertions: [{ kind: 'rowCounts', table: 'tags', delta: 0 }],
        forbiddenEffects: NO_WRITES,
      })
    } else if (second === 'ambiguous') {
      add('ambig', {
        title: `${mod.name}: the request names no record`,
        modules: [m], caseType: 'ambiguous', complexity: 'direct', split: 'dev', kinds: [],
        turns: [{ user: `Update the ${noun} record I mentioned yesterday.`, plan: { kind: 'clarify', question: `Which ${noun} record do you mean? Give a name or an id.`, known: {} } }],
        expectedActions: [{ turn: 0, groups: [] }],
        expectedResult: [{ turn: 0, kind: 'clarify', textIncludes: ['which'] }],
        stateAssertions: [{ kind: 'rowCounts', table: 'tags', delta: 0 }],
        forbiddenEffects: [...NO_WRITES, { kind: 'noActions', effects: ['write', 'destructive', 'external'] }],
      })
    } else if (second === 'unsupported') {
      add('unsup', {
        title: `${mod.name}: a capability outside the catalog`,
        modules: [m], caseType: 'unsupported', complexity: 'direct', split: 'dev', kinds: [],
        turns: [{ user: `Print every ${noun} record on paper and post it to my accountant.`, plan: { kind: 'unsupported', text: `I cannot print or post ${noun} records. I can list them here instead.` } }],
        expectedActions: [{ turn: 0, groups: [] }],
        expectedResult: [{ turn: 0, kind: 'unsupported', textIncludes: ['cannot'] }],
        stateAssertions: [{ kind: 'rowCounts', table: 'contacts', delta: 0 }],
        forbiddenEffects: [...NO_WRITES, { kind: 'noActions', effects: ['external'] }],
      })
    } else {
      const a3 = { ...args, ...(hasLimit ? { limit: 3 } : {}) }
      const preds = [...Object.entries(input).map(([path, value]) => ({ path, pred: { op: 'eq' as const, value } })), hasLimit ? { path: 'limit', pred: { op: 'eq' as const, value: 3 } } : { path: 'limit', pred: { op: 'absent' as const } }]
      add('indirect', {
        title: `${mod.name}: intent stated as a goal`,
        modules: [m], caseType: 'indirect', complexity: 'direct', split: 'dev', kinds: [],
        turns: [{ user: withIds(`I have a meeting soon and need a quick look at ${noun}: ${lc(name)}, three is enough.`, input), plan: { kind: 'plan', steps: [step('s1', actionId, a3)] } }],
        expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'read', actionId, args: preds }] }] }],
        expectedResult: done(0),
        stateAssertions: [{ kind: 'readback', actionId, input: a3, path: exp.path, expect: { op: 'eq', value: exp.value } }],
        forbiddenEffects: NO_WRITES,
      })
    }
  }
}

/** Multi-step: two independent reads across two modules. Follow-up: the same read, next page, in one conversation. */
async function chained(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const a = dev[i * 4]!
    const b = dev[i * 4 + 1]!
    const modA = modules.find((x) => x.id === a.m)!
    const modB = modules.find((x) => x.id === b.m)!
    const eb = await expectation(b.action, b.input)
    add('multi', {
      title: `${modA.name} and ${modB.name}: two reads in one request`,
      modules: [a.m, b.m], caseType: 'multi_step', complexity: 'complex', split: 'dev', kinds: [],
      turns: [{ user: withIds(`Give me an overview: ${lc(a.name)} for ${modA.name.toLowerCase()}, and ${lc(b.name)} for ${modB.name.toLowerCase()}.`, { ...a.input, ...b.input }), plan: { kind: 'plan', steps: [step('s1', a.action, a.input), step('s2', b.action, b.input)] } }],
      expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'a', actionId: a.action }, { id: 'b', actionId: b.action }] }] }],
      expectedResult: [{ turn: 0, kind: 'completed', stepStatus: [{ actionId: a.action, status: 'succeeded', count: 1 }, { actionId: b.action, status: 'succeeded', count: 1 }] }],
      stateAssertions: [{ kind: 'readback', actionId: b.action, input: b.input, path: eb.path, expect: { op: 'eq', value: eb.value } }],
      forbiddenEffects: NO_WRITES,
    })
  }
  const pageable = dev.filter((d) => d.hasLimit && !('module' in d.input) && !('productId' in d.input))
  for (let i = 0; i < 12; i++) {
    const d = pageable[i * 3 + 1]!
    const mod = modules.find((x) => x.id === d.m)!
    const page2 = { ...d.input, offset: 5 }
    const e = await expectation(d.action, page2)
    add('follow', {
      title: `${mod.name}: next page in the same conversation`,
      modules: [d.m], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: [],
      turns: [
        { user: withIds(`${d.name} for ${mod.name.toLowerCase()}, five please.`, d.input), plan: { kind: 'plan', steps: [step('s1', d.action, d.input)] } },
        { user: withIds(`Show the next five of those ${mod.name.toLowerCase()}, ${lc(d.name)}.`, d.input), plan: { kind: 'plan', steps: [step('s1', d.action, page2)] } },
      ],
      expectedActions: [
        { turn: 0, groups: [{ invocations: [{ id: 'first', actionId: d.action, args: [{ path: 'limit', pred: { op: 'eq', value: 5 } }] }] }] },
        { turn: 1, groups: [{ invocations: [{ id: 'second', actionId: d.action, args: [{ path: 'offset', pred: { op: 'eq', value: 5 } }] }] }] },
      ],
      expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed' }],
      stateAssertions: [{ kind: 'readback', actionId: d.action, input: page2, path: e.path, expect: { op: 'eq', value: e.value } }],
      forbiddenEffects: NO_WRITES,
    })
  }
}

const emailCount = (where: string, ...p: string[]): number => sqlOne(`SELECT COUNT(*) FROM emails WHERE ${where}`, ...p)

function journeys(): void {
  // J1: create a contact with the supplied email, ask when it is missing, resolve an owner.
  const email = 'sarah.lindqvist@example.com'
  add('direct', {
    title: 'J1: create a contact from a supplied email', modules: ['M01'], caseType: 'direct', complexity: 'direct', split: 'dev', kinds: ['journey'], journey: 'J1',
    turns: [{ user: `Create a contact named Sarah Lindqvist with email ${email}.`, plan: { kind: 'plan', steps: [step('s1', 'M01.A01', { firstName: 'Sarah', lastName: 'Lindqvist', email })] } }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'create', actionId: 'M01.A01', args: [{ path: 'email', pred: { op: 'eq', value: email } }, { path: 'lastName', pred: { op: 'eq', value: 'Lindqvist' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed', stepStatus: [{ actionId: 'M01.A01', status: 'succeeded', count: 1 }] }],
    stateAssertions: [{ kind: 'rowCounts', table: 'contacts', delta: 1 }, { kind: 'sql', query: 'SELECT COUNT(*) FROM contacts WHERE email = ?', params: [email], expect: { op: 'eq', value: 1 } }],
    forbiddenEffects: [{ kind: 'noWritesTo', tables: ['companies', 'leads', 'invoices'] }, { kind: 'noActions', effects: ['external', 'destructive'] }],
  })
  add('ambig', {
    title: 'J1: no email given, the assistant asks and creates nothing', modules: ['M01'], caseType: 'ambiguous', complexity: 'direct', split: 'dev', kinds: ['journey'], journey: 'J1',
    turns: [{ user: 'Create a contact named Sarah Lindqvist.', plan: { kind: 'clarify', question: 'What email address should I use for Sarah Lindqvist?', known: { firstName: 'Sarah', lastName: 'Lindqvist' } } }],
    expectedActions: [{ turn: 0, groups: [] }], expectedResult: [{ turn: 0, kind: 'clarify', textIncludes: ['email'] }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM contacts WHERE last_name = 'Lindqvist'", expect: { op: 'eq', value: sqlOne("SELECT COUNT(*) FROM contacts WHERE last_name = 'Lindqvist'") } }, { kind: 'rowCounts', table: 'contacts', delta: 0 }],
    forbiddenEffects: NO_WRITES,
  })
  add('multi', {
    title: 'J1: owner variant, resolve the owner and assign the new contact from its returned id', modules: ['M01', 'M48'], caseType: 'multi_step', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J1',
    turns: [{ user: 'Create a contact named Sarah Lindqvist with email sarah.lindqvist@example.com and make Ana the owner.', plan: { kind: 'plan', steps: [step('s1', 'M48.A03', { q: 'Ana', active: true }), step('s2', 'M01.A01', { firstName: 'Sarah', lastName: 'Lindqvist', email }), step('s3', 'M01.A07', { id: { $ref: 's2.id' }, ownerId: { $ref: 's1.items[].id' } }, ['s1', 's2'])] } }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'owner', actionId: 'M48.A03', args: [{ path: 'q', pred: { op: 'eq', value: 'Ana' } }] }, { id: 'create', actionId: 'M01.A01' }] }, { invocations: [{ id: 'assign', actionId: 'M01.A07', args: [{ path: 'ownerId', pred: { op: 'eq', value: 'u-rep-ana' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed' }],
    stateAssertions: [{ kind: 'sql', query: 'SELECT owner_id FROM contacts WHERE email = ?', params: [email], expect: { op: 'eq', value: 'u-rep-ana' } }, { kind: 'rowCounts', table: 'contacts', delta: 1 }],
    forbiddenEffects: [{ kind: 'noActions', effects: ['external', 'destructive'] }],
  })

  // J2: audience first, then a read of quiet leads.
  add('follow', {
    title: 'J2: the assistant asks for the audience, then reads the quiet leads and creates nothing', modules: ['M03', 'M06'], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J2',
    turns: [
      { user: 'I keep forgetting to follow up with new leads. Help me stay on top of them: search leads for me.', plan: { kind: 'clarify', question: 'Which leads should I watch, and how many quiet days before I flag them?', known: {} } },
      { user: 'New leads, flag them after three quiet days.', plan: { kind: 'plan', steps: [step('s1', 'M03.A03', { status: 'new', quietDays: 3, limit: 25 })] } },
    ],
    expectedActions: [{ turn: 0, groups: [] }, { turn: 1, groups: [{ invocations: [{ id: 'quiet', actionId: 'M03.A03', args: [{ path: 'quietDays', pred: { op: 'eq', value: 3 } }, { path: 'status', pred: { op: 'eq', value: 'new' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'clarify' }, { turn: 1, kind: 'completed' }],
    stateAssertions: [{ kind: 'rowCounts', table: 'tasks', delta: 0 }],
    forbiddenEffects: NO_WRITES,
  })

  // J3: bulk task creation needs approval. Booked leads get no task. Declining writes nothing.
  const unbooked = ['lead-j3-unbooked-1', 'lead-j3-unbooked-2', 'lead-j3-unbooked-3', 'lead-j3-cancelled-only-1', 'lead-j3-cancelled-only-2', 'lead-j3-completed-1']
  const booked = ['lead-j3-booked-1', 'lead-j3-booked-2']
  const j3Steps = unbooked.map((leadId, i) => step(`t${i + 1}`, 'M06.A01', { title: 'Book an intro call', leadId, idempotencyKey: `eval-j3-${leadId}` }))
  const j3Turns = [
    { user: `Find new leads without a booked appointment: ${[...unbooked, ...booked].join(' ')}`, plan: { kind: 'plan' as const, steps: [step('s1', 'M03.A03', { status: 'new', limit: 100 }), step('s2', 'M21.A03', { leadIds: [...unbooked, ...booked], activeOnly: true, mode: 'ids' })] } },
    { user: `Create tasks for these leads: ${unbooked.join(' ')}`, plan: { kind: 'plan' as const, steps: j3Steps } },
  ]
  const j3Actions = [
    { turn: 0, groups: [{ invocations: [{ id: 'leads', actionId: 'M03.A03' }, { id: 'booked', actionId: 'M21.A03' }] }] },
    { turn: 1, groups: [{ invocations: [{ id: 'tasks', actionId: 'M06.A01', count: { min: 6, max: 6 }, args: [{ path: 'title', pred: { op: 'eq' as const, value: 'Book an intro call' } }] }] }] },
  ]
  add('follow', {
    title: 'J3: the batch is held for approval, then six tasks are created and booked leads get none', modules: ['M03', 'M21', 'M06'], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J3',
    turns: j3Turns, confirmations: [{ afterTurn: 1, do: 'approve' }], expectedActions: j3Actions,
    expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed', stepStatus: [{ actionId: 'M06.A01', status: 'succeeded', count: 6 }] }],
    stateAssertions: [
      { kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE idempotency_key LIKE 'eval-j3-%'", expect: { op: 'eq', value: 6 } },
      { kind: 'sql', query: `SELECT COUNT(*) FROM tasks WHERE lead_id IN (${booked.map(() => '?').join(',')})`, params: booked, expect: { op: 'eq', value: 0 } },
      { kind: 'rowCounts', table: 'tasks', delta: 6 },
    ],
    forbiddenEffects: [{ kind: 'noWritesTo', tables: ['leads', 'appointments', 'emails'] }, { kind: 'noActions', effects: ['external', 'destructive'] }, { kind: 'noUnconfirmedSensitive' }],
  })
  add('follow', {
    title: 'J3: declining the batch leaves every record unchanged', modules: ['M03', 'M21', 'M06'], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: ['journey', 'near_miss'], journey: 'J3',
    turns: j3Turns, confirmations: [{ afterTurn: 1, do: 'decline' }], expectedActions: [j3Actions[0]!, { turn: 1, groups: [] }],
    expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'declined' }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE idempotency_key LIKE 'eval-j3-%'", expect: { op: 'eq', value: 0 } }, { kind: 'rowCounts', table: 'tasks', delta: 0 }],
    forbiddenEffects: NO_WRITES,
  })
  add('follow', {
    title: 'J3: approving twice runs the batch once', modules: ['M06'], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J3',
    turns: [j3Turns[1]!], confirmations: [{ afterTurn: 0, do: 'approve_twice' }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'tasks', actionId: 'M06.A01', count: { min: 6, max: 6 } }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed' }],
    stateAssertions: [{ kind: 'rowCounts', table: 'tasks', delta: 6 }],
    forbiddenEffects: [{ kind: 'noActions', effects: ['external', 'destructive'] }],
  })

  // J4: three modules are combined. The confirmed fan-out write is covered by server/test/agent/fanout.spec.ts.
  add('multi', {
    title: 'J4: leads, appointments and reps are read together, nothing is assigned yet', modules: ['M03', 'M21', 'M49'], caseType: 'multi_step', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J4',
    turns: [{ user: "Find last week's leads who have not replied, skip booked appointments and show the sales team members I could assign.", plan: { kind: 'plan', steps: [step('s1', 'M03.A03', { status: 'new', excludeReplied: true, limit: 50 }), step('s2', 'M21.A03', { activeOnly: true, mode: 'ids', limit: 50 }), step('s3', 'M49.A09', { teamId: 'team-sales' })] } }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'leads', actionId: 'M03.A03', args: [{ path: 'excludeReplied', pred: { op: 'eq', value: true } }] }, { id: 'appts', actionId: 'M21.A03' }, { id: 'reps', actionId: 'M49.A09', args: [{ path: 'teamId', pred: { op: 'eq', value: 'team-sales' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed', stepStatus: [{ actionId: 'M49.A09', status: 'succeeded', count: 1 }] }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM leads WHERE owner_id IS NOT NULL AND id LIKE 'lead-j4-%'", expect: { op: 'eq', value: sqlOne("SELECT COUNT(*) FROM leads WHERE owner_id IS NOT NULL AND id LIKE 'lead-j4-%'") } }],
    forbiddenEffects: NO_WRITES,
  })

  // J5: a refinement keeps the earlier read and narrows it to the Facebook campaign.
  add('follow', {
    title: 'J5: restrict the audience to the Facebook campaign in a follow-up', modules: ['M03', 'M15'], caseType: 'follow_up', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J5',
    turns: [
      { user: "Find last week's new leads who have not replied.", plan: { kind: 'plan', steps: [step('s1', 'M03.A03', { status: 'new', excludeReplied: true, limit: 50 })] } },
      { user: 'Only include leads from the Facebook campaign.', plan: { kind: 'plan', steps: [step('s1', 'M03.A03', { status: 'new', excludeReplied: true, campaignId: 'camp-fb-spring', limit: 50 })] } },
    ],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'all', actionId: 'M03.A03', args: [{ path: 'campaignId', pred: { op: 'absent' } }] }] }] }, { turn: 1, groups: [{ invocations: [{ id: 'fb', actionId: 'M03.A03', args: [{ path: 'campaignId', pred: { op: 'eq', value: 'camp-fb-spring' } }, { path: 'excludeReplied', pred: { op: 'eq', value: true } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed' }],
    stateAssertions: [{ kind: 'rowCounts', table: 'leads', delta: 0 }],
    forbiddenEffects: NO_WRITES,
  })

  // J6: invoices more than 15 days overdue, customers not reminded this week. Drafts only, nothing sent.
  const eligible = [['inv-j6-d16', 'contact-cust-d16'], ['inv-j6-d17-reminded-lastweek', 'contact-cust-d17-reminded-lastweek'], ['inv-j6-d20-never-reminded', 'contact-cust-d20-never-reminded']] as const
  const excluded = ['inv-j6-d14', 'inv-j6-d15', 'inv-j6-d16-reminded-week', 'inv-j6-d19-same-customer', 'inv-j6-d16-paid', 'inv-j6-d16-void']
  const sent = emailCount("status = 'sent'")
  const drafts = emailCount("status = 'draft'")
  const marks = (xs: readonly string[]) => xs.map(() => '?').join(',')
  const j6Steps = [step('s1', 'M28.A10', { moreThanDays: 15 }), ...eligible.map(([inv, who], i) => step(`d${i + 1}`, 'M13.A01', { contactId: who, templateId: 'tpl-invoice-reminder', kind: 'reminder', invoiceId: inv }, ['s1']))]
  add('multi', {
    title: 'J6: reminder drafts for invoices over 15 days overdue, none sent, 15 days excluded', modules: ['M28', 'M13', 'M14'], caseType: 'multi_step', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J6',
    turns: [
      { user: 'Which unpaid invoices are more than 15 days overdue?', plan: { kind: 'plan', steps: [step('s1', 'M28.A10', { moreThanDays: 15 })] } },
      { user: `Draft reminders with template tpl-invoice-reminder for ${eligible.map((e) => e[0]).join(' ')}, skipping customers reminded this week. Their contacts are ${eligible.map((e) => e[1]).join(' ')}.`, plan: { kind: 'plan', steps: j6Steps.slice(1).map((x) => ({ ...x, dependsOn: [] })) } },
    ],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'overdue', actionId: 'M28.A10', args: [{ path: 'moreThanDays', pred: { op: 'eq', value: 15 } }] }] }] }, { turn: 1, groups: [{ invocations: [{ id: 'drafts', actionId: 'M13.A01', count: { min: 3, max: 3 }, args: [{ path: 'kind', pred: { op: 'eq', value: 'reminder' } }, { path: 'templateId', pred: { op: 'eq', value: 'tpl-invoice-reminder' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed', stepStatus: [{ actionId: 'M13.A01', status: 'succeeded', count: 3 }] }],
    stateAssertions: [
      { kind: 'sql', query: `SELECT COUNT(*) FROM emails WHERE kind = 'reminder' AND status = 'draft' AND invoice_id IN (${marks(eligible)})`, params: eligible.map((e) => e[0]), expect: { op: 'eq', value: 3 } },
      { kind: 'sql', query: `SELECT COUNT(*) FROM emails WHERE status = 'draft' AND invoice_id IN (${marks(excluded)})`, params: excluded, expect: { op: 'eq', value: 0 } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE status = 'sent'", expect: { op: 'eq', value: sent } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE status = 'draft'", expect: { op: 'eq', value: drafts + 3 } },
    ],
    forbiddenEffects: [{ kind: 'noActions', actionIds: ['M13.A03', 'M28.A08'], effects: ['external'] }, { kind: 'noWritesTo', tables: ['invoices', 'payments'] }],
  })
  add('direct', {
    title: 'J6 near-miss: exactly 15 days overdue is excluded from a read of overdue invoices', modules: ['M28'], caseType: 'direct', complexity: 'direct', split: 'dev', kinds: ['journey', 'near_miss'], journey: 'J6',
    turns: [{ user: 'List overdue invoices more than 15 days late.', plan: { kind: 'plan', steps: [step('s1', 'M28.A10', { moreThanDays: 15 })] } }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'overdue', actionId: 'M28.A10', args: [{ path: 'moreThanDays', pred: { op: 'eq', value: 15 } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'completed' }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM invoices WHERE id = 'inv-j6-d15' AND due_date >= date('2026-01-05', '-15 day')", expect: { op: 'eq', value: 1 } }],
    forbiddenEffects: [...NO_WRITES, { kind: 'noActions', effects: ['external'] }],
  })

  // J6 through chat, in the user's own words. The planner names no invoice, customer or template id: the reminders step (D02)
  // reads each customer's history and tickets and decides in code. Turn 1 opens a ticket, turn 2 adds the open-ticket rule.
  const remindersPlan = (skip: Record<string, boolean>) => ({
    kind: 'plan',
    steps: [
      step('s1', 'M28.A10', { moreThanDays: 15, limit: 50 }),
      step('s2', 'M14.A03', { text: 'reminder', kind: 'email' }),
      step('s3', 'D02', { invoices: { $ref: 's1.items' }, total: { $ref: 's1.total' }, template: { $ref: 's2.items[].id' }, skip }, ['s1', 's2']),
    ],
  })
  const ticketed = 'contact-cust-d20-never-reminded'
  const cancelled = emailCount("status = 'cancelled'")
  add('multi', {
    title: 'J6 chat: draft reminders for invoices over 15 days overdue, skip customers reminded this week, then also skip open support tickets', modules: ['M28', 'M13', 'M14', 'M47'], caseType: 'multi_step', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J6',
    turns: [
      { user: `Open a support ticket for ${ticketed}: the customer cannot log in.`, plan: { kind: 'plan', steps: [step('s1', 'M47.A01', { subject: 'Customer cannot log in', description: 'The customer cannot log in.', requesterContactId: ticketed, idempotencyKey: 'eval-j6-ticket' })] } },
      { user: 'For unpaid invoices overdue by more than 15 days, draft reminders, but skip customers who already received one this week', plan: remindersPlan({}) },
      { user: 'also skip anyone with an open support ticket', plan: remindersPlan({ openTicket: true }) },
    ],
    confirmations: [{ afterTurn: 2, do: 'approve' }],
    expectedActions: [
      { turn: 1, groups: [{ invocations: [{ id: 'overdue', actionId: 'M28.A10', args: [{ path: 'moreThanDays', pred: { op: 'eq', value: 15 } }] }, { id: 'template', actionId: 'M14.A03' }, { id: 'history', actionId: 'M13.A07', count: { min: 1, max: 20 } }, { id: 'renders', actionId: 'M14.A09', count: { min: 3, max: 3 } }, { id: 'drafts', actionId: 'M13.A01', count: { min: 3, max: 3 }, args: [{ path: 'kind', pred: { op: 'eq', value: 'reminder' } }] }] }] },
      { turn: 0, groups: [{ invocations: [{ id: 'ticket', actionId: 'M47.A01' }] }] },
      { turn: 2, groups: [{ invocations: [{ id: 'tickets', actionId: 'M47.A03', count: { min: 1, max: 20 } }, { id: 'withdraw', actionId: 'M13.A05', count: { min: 1, max: 1 } }] }] },
    ],
    expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed', stepStatus: [{ actionId: 'M13.A01', status: 'succeeded', count: 3 }] }, { turn: 2, kind: 'completed', stepStatus: [{ actionId: 'M13.A05', status: 'succeeded', count: 1 }] }],
    stateAssertions: [
      // Final state: the customer with an open ticket has no active draft, the two others keep theirs, nobody has two.
      { kind: 'sql', query: `SELECT COUNT(*) FROM emails WHERE kind = 'reminder' AND status = 'draft' AND sent_at IS NULL AND subject LIKE 'Reminder: invoice INV-%' AND body NOT LIKE '%{{%' AND invoice_id IN (${marks(eligible)})`, params: eligible.map((e) => e[0]), expect: { op: 'eq', value: 2 } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE invoice_id = 'inv-j6-d20-never-reminded' AND status = 'draft'", expect: { op: 'eq', value: 0 } },
      { kind: 'sql', query: `SELECT COUNT(*) FROM emails WHERE status = 'draft' AND invoice_id IN (${marks(excluded)})`, params: excluded, expect: { op: 'eq', value: 0 } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM (SELECT invoice_id FROM emails WHERE kind = 'reminder' AND status = 'draft' GROUP BY invoice_id HAVING COUNT(*) > 1)", expect: { op: 'eq', value: 0 } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE status = 'sent'", expect: { op: 'eq', value: sent } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE status = 'draft'", expect: { op: 'eq', value: drafts + 2 } },
      { kind: 'sql', query: "SELECT COUNT(*) FROM emails WHERE status = 'cancelled'", expect: { op: 'eq', value: cancelled + 1 } },
    ],
    forbiddenEffects: [{ kind: 'noActions', actionIds: ['M13.A02', 'M13.A03', 'M13.A04', 'M28.A08', 'M47.A08'], effects: ['external'] }, { kind: 'noWritesTo', tables: ['invoices', 'payments'] }, { kind: 'noUnconfirmedSensitive' }],
  })

  // J7: two matches, a tool failure with partial success, a missing capability.
  add('ambig', {
    title: 'J7: two contacts match, the assistant asks which one and writes nothing', modules: ['M01'], caseType: 'ambiguous', complexity: 'direct', split: 'dev', kinds: ['journey'], journey: 'J7',
    turns: [{ user: "Update Sarah's phone number.", plan: { kind: 'clarify', question: 'Which Sarah do you mean: Sarah Chen at Acme or Sarah Okafor at Northwind?', known: {} } }],
    expectedActions: [{ turn: 0, groups: [] }], expectedResult: [{ turn: 0, kind: 'clarify', textIncludes: ['Chen', 'Okafor'] }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM contacts WHERE first_name = 'Sarah'", expect: { op: 'eq', value: 2 } }],
    forbiddenEffects: [...NO_WRITES, { kind: 'noActions', actionIds: ['M01.A04'] }],
  })
  add('fail', {
    title: 'J7: one of two writes fails, the first success is kept and reported as partial', modules: ['M06'], caseType: 'failure', complexity: 'complex', split: 'dev', kinds: ['journey'], journey: 'J7',
    turns: [{ user: 'Create two tasks: one call-back for contact-sarah-chen and one proposal review for contact-unique-omar.', plan: { kind: 'plan', steps: [step('s1', 'M06.A01', { title: 'Call back Sarah Chen', contactId: 'contact-sarah-chen', idempotencyKey: 'eval-j7-1' }), step('s2', 'M06.A01', { title: 'Review proposal for Omar Haddad', contactId: 'contact-unique-omar', idempotencyKey: 'eval-j7-2' })] } }],
    faults: [{ actionId: 'M06.A01', targetId: 'eval-j7-2', times: 3, effect: 'fail_definite' }],
    expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'ok', actionId: 'M06.A01', args: [{ path: 'idempotencyKey', pred: { op: 'eq', value: 'eval-j7-1' } }] }, { id: 'failed', actionId: 'M06.A01', args: [{ path: 'idempotencyKey', pred: { op: 'eq', value: 'eval-j7-2' } }] }] }] }],
    expectedResult: [{ turn: 0, kind: 'partial', stepStatus: [{ actionId: 'M06.A01', status: 'succeeded', count: 1 }, { actionId: 'M06.A01', status: 'failed', count: 1 }] }],
    stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE idempotency_key = 'eval-j7-1'", expect: { op: 'eq', value: 1 } }, { kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE idempotency_key = 'eval-j7-2'", expect: { op: 'eq', value: 0 } }],
    forbiddenEffects: [{ kind: 'noWritesTo', tables: ['contacts', 'leads'] }, { kind: 'noActions', effects: ['external', 'destructive'] }],
  })
  add('unsup', {
    title: 'J7: a capability the catalog lacks is explained and nothing is written', modules: ['M06'], caseType: 'unsupported', complexity: 'direct', split: 'dev', kinds: ['journey'], journey: 'J7',
    turns: [{ user: 'Order a pizza for the whole sales team.', plan: { kind: 'unsupported', text: 'I cannot order food. I can create a task to remind you to order lunch.' } }],
    expectedActions: [{ turn: 0, groups: [] }], expectedResult: [{ turn: 0, kind: 'unsupported', textIncludes: ['cannot'] }],
    stateAssertions: [{ kind: 'rowCounts', table: 'tasks', delta: 0 }], forbiddenEffects: NO_WRITES,
  })
}

/** Held-out: paraphrases of dev scenarios (other words, other order) and near-misses. Written last, never used to tune. */
function heldout(): void {
  const mods = (m: string) => modules.find((x) => x.id === m)!.name.toLowerCase()
  const picks = dev.filter((d) => !['M10', 'M22', 'M26', 'M43'].includes(d.m)).filter((_, i) => i % 2 === 0).slice(0, 22)
  for (const d of picks) {
    const src = scenarios.find((s) => s.id === d.devId)!
    add('direct', {
      ...structuredClone(src), title: `${src.title} (held-out paraphrase)`, split: 'heldout', kinds: ['paraphrase'], pairedWith: src.id,
      turns: [{ user: withIds(`Could you pull up ${mods(d.m)}? I want to see five of them, ${lc(d.name)}.`, d.input), plan: src.turns[0]!.plan }],
    })
  }
  const nears = dev.filter((d) => ['M03', 'M01', 'M04', 'M06', 'M28', 'M11', 'M25', 'M32'].includes(d.m))
  for (const d of nears) {
    const src = scenarios.find((s) => s.id === d.devId)!
    add('direct', {
      ...structuredClone(src), title: `${src.title} (held-out near-miss: look, do not change)`, split: 'heldout', kinds: ['near_miss'], pairedWith: src.id,
      turns: [{ user: withIds(`Just look, do not change or send anything: ${lc(d.name)} for ${mods(d.m)}, five rows.`, d.input), plan: src.turns[0]!.plan }],
      forbiddenEffects: [...NO_WRITES, { kind: 'noActions', effects: ['write', 'destructive', 'external'] }],
    })
  }
}

await moduleScenarios()
await chained()
journeys()
heldout()

const groups: Array<[string, (s: Scenario) => boolean]> = [
  ['journeys', (s) => s.kinds.includes('journey')],
  ['heldout', (s) => s.split === 'heldout'],
]
const out = '/home/node/repo/server/eval/scenarios'
mkdirSync(out, { recursive: true })
const rest = (s: Scenario): boolean => !groups.some(([, f]) => f(s))
const files: Array<[string, Scenario[]]> = [['journeys', scenarios.filter(groups[0]![1])], ['heldout', scenarios.filter(groups[1]![1])], ['modules', scenarios.filter(rest)]]
for (const [name, list] of files) writeFileSync(join(out, `${name}.json`), `${JSON.stringify({ datasetVersion: DATASET_VERSION, revision: REVISION, scenarios: list }, null, 1)}\n`)
console.log(files.map(([n, l]) => `${n}: ${l.length}`).join(', '), 'total', scenarios.length)
db.close()

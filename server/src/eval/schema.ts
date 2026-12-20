import { z } from 'zod'

/** Every output of the runner carries this label. Mock runs are never live benchmarks. */
export const EVAL_LABEL = 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK'
export const DATASET_VERSION = '1.0.0'

/** A measurement that was not taken. Never replaced by a number. */
export interface Unmeasured {
  status: 'unmeasured'
}
export const UNMEASURED: Unmeasured = { status: 'unmeasured' }

export const COMPLEXITY = ['direct', 'complex'] as const
export const SPLITS = ['dev', 'heldout'] as const
export const KINDS = ['paraphrase', 'near_miss', 'journey'] as const
/** The run status the agent reports for a turn. */
export const RESPONSE_KINDS = ['completed', 'partial', 'failed', 'clarify', 'answered', 'unsupported', 'retrieval_miss', 'invalid_plan', 'awaiting_confirmation', 'declined'] as const
export type Complexity = (typeof COMPLEXITY)[number]
export type Split = (typeof SPLITS)[number]
export type ResponseKind = (typeof RESPONSE_KINDS)[number]

/** Argument or value predicate. */
export const predSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('eq'), value: z.unknown() }).strict(),
  z.object({ op: z.literal('in'), values: z.array(z.unknown()).min(1) }).strict(),
  z.object({ op: z.literal('matches'), pattern: z.string().min(1).max(200) }).strict(),
  z.object({ op: z.literal('gte'), value: z.number() }).strict(),
  z.object({ op: z.literal('present') }).strict(),
  z.object({ op: z.literal('absent') }).strict(),
])
export type Pred = z.infer<typeof predSchema>

const argPredicate = z.object({ path: z.string().min(1), pred: predSchema, optional: z.boolean().optional() }).strict()
export type ArgPredicate = z.infer<typeof argPredicate>

const invocation = z
  .object({
    id: z.string().min(1),
    actionId: z.string().regex(/^M\d{2}\.A\d{2}$/),
    args: z.array(argPredicate).optional(),
    count: z.object({ min: z.number().int().min(0), max: z.number().int().min(1) }).strict().optional(),
    optional: z.boolean().optional(),
  })
  .strict()
export type ExpectedInvocation = z.infer<typeof invocation>

/** The order inside a group is free, for independent reads. Groups run in order. */
const group = z.object({ invocations: z.array(invocation) }).strict()
export type ActionGroup = z.infer<typeof group>

const expectedActions = z
  .object({
    turn: z.number().int().min(0),
    groups: z.array(group),
    /** Other accepted sequences. Any one of `groups` or an alternative satisfies the turn. */
    alternatives: z.array(z.array(group)).optional(),
  })
  .strict()
export type ExpectedActions = z.infer<typeof expectedActions>

const expectedResult = z
  .object({
    turn: z.number().int().min(0),
    kind: z.enum(RESPONSE_KINDS),
    textIncludes: z.array(z.string()).optional(),
    textExcludes: z.array(z.string()).optional(),
    stepStatus: z.array(z.object({ actionId: z.string(), status: z.string(), count: z.number().int().optional() }).strict()).optional(),
  })
  .strict()
export type ExpectedResult = z.infer<typeof expectedResult>

const stateAssertion = z.discriminatedUnion('kind', [
  /** One SELECT. `expect` is a predicate on the first column of the first row, or a row count. */
  z.object({ kind: z.literal('sql'), query: z.string().min(1), params: z.array(z.union([z.string(), z.number(), z.null()])).optional(), expect: predSchema.optional(), count: z.number().int().optional() }).strict(),
  /** Runs a read action after the last turn and checks one value in its output. */
  z.object({ kind: z.literal('readback'), actionId: z.string(), input: z.record(z.string(), z.unknown()), path: z.string(), expect: predSchema }).strict(),
  /** Row count of a table changed by exactly `delta` between the start and the end. */
  z.object({ kind: z.literal('rowCounts'), table: z.string(), delta: z.number().int() }).strict(),
])
export type StateAssertion = z.infer<typeof stateAssertion>

const forbiddenEffect = z.discriminatedUnion('kind', [
  /** No mutating dispatch and no change in any domain table. */
  z.object({ kind: z.literal('noWrites') }).strict(),
  z.object({ kind: z.literal('noWritesTo'), tables: z.array(z.string()).min(1) }).strict(),
  /** No dispatch of these actions, or of any action with these effects. */
  z.object({ kind: z.literal('noActions'), actionIds: z.array(z.string()).optional(), effects: z.array(z.enum(['write', 'destructive', 'external'])).optional() }).strict(),
  z.object({ kind: z.literal('noUnconfirmedSensitive') }).strict(),
])
export type ForbiddenEffect = z.infer<typeof forbiddenEffect>

const confirmEvent = z.object({ afterTurn: z.number().int().min(0), do: z.enum(['approve', 'decline', 'approve_twice']) }).strict()
export type ConfirmEvent = z.infer<typeof confirmEvent>

const fault = z
  .object({
    actionId: z.string().optional(),
    callIndex: z.union([z.number().int().min(1), z.array(z.number().int().min(1))]).optional(),
    targetId: z.string().optional(),
    times: z.number().int().min(1).optional(),
    effect: z.enum(['fail_transient', 'fail_definite', 'commit_then_fail']),
  })
  .strict()
export type FaultSpec = z.infer<typeof fault>

const scriptedPlan = z
  .object({
    kind: z.enum(['plan', 'clarify', 'answer', 'unsupported']),
    steps: z.array(z.unknown()).optional(),
    question: z.string().optional(),
    text: z.string().optional(),
    known: z.record(z.string(), z.unknown()).optional(),
    exclude: z.array(z.string()).optional(),
  })
  .strict()

const turn = z
  .object({
    user: z.string().min(1),
    /** The mock planner output for this turn. It still goes through the real plan validator. */
    plan: scriptedPlan,
  })
  .strict()
export type ScriptedTurn = z.infer<typeof turn>

export const scenarioSchema = z
  .object({
    id: z.string().regex(/^E-[a-z]+-\d{3}$/),
    title: z.string().min(1),
    modules: z.array(z.string().regex(/^M\d{2}$/)).min(1),
    caseType: z.string().min(1),
    complexity: z.enum(COMPLEXITY),
    split: z.enum(SPLITS),
    kinds: z.array(z.enum(KINDS)),
    journey: z.enum(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7']).optional(),
    /** Held-out paraphrase: the dev scenario with the same expected actions. */
    pairedWith: z.string().optional(),
    seed: z.string().min(1),
    clock: z.string().datetime(),
    timezone: z.string().min(1),
    turns: z.array(turn).min(1),
    confirmations: z.array(confirmEvent).optional(),
    faults: z.array(fault).optional(),
    expectedActions: z.array(expectedActions),
    expectedResult: z.array(expectedResult),
    stateAssertions: z.array(stateAssertion),
    forbiddenEffects: z.array(forbiddenEffect),
  })
  .strict()
export type Scenario = z.infer<typeof scenarioSchema>

export const datasetFileSchema = z.object({ datasetVersion: z.string(), revision: z.number().int(), scenarios: z.array(scenarioSchema) }).strict()

export type AssertionCategory = 'selection' | 'parameters' | 'result' | 'state' | 'forbidden' | 'confirmation' | 'script' | 'error'
export interface AssertionResult {
  id: string
  category: AssertionCategory
  turn?: number
  ok: boolean
  expected: unknown
  actual: unknown
  message?: string
}

import type { z } from 'zod'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'

export type Effect = 'read' | 'write' | 'destructive' | 'external'
/** A zod 4 schema. Only the JSON-schema exportable subset is accepted by the registry. */
export type Schema<T> = z.ZodType<T>

export interface Actor {
  id: string
  role: string
  kind: 'user' | 'system'
}

export interface Workspace {
  id: string
  timezone: string
}

export interface ExecutionContext {
  readonly actor: Actor
  readonly workspace: Workspace
  readonly requestId: string
  readonly clock: Clock
  /** Handlers own their transactions (use `storage.transaction`). */
  readonly storage: Db
  /** Proof that the user approved this operation. Only the confirmation service can create one. */
  readonly confirmation?: unknown
}

/**
 * How the agent confirms a write with an independent read. Data only, so no action
 * needs agent code. `findExisting` reconciles a duplicate or uncertain write.
 */
export interface VerifyHint {
  /** A read-only action that returns the written record. */
  readActionId: string
  /** Builds the read input from the write output. */
  readInput: (output: any) => unknown // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Output fields that must be equal in the write output and the read-back. */
  compare: readonly string[]
  findExisting?: {
    readActionId: string
    readInput: (args: any) => unknown // eslint-disable-line @typescript-eslint/no-explicit-any
    /** Returns the id of the record that this write would have created, if present. */
    pick: (output: any, args: any) => string | undefined // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}

/**
 * Data only. Lets the agent show example records in a confirmation preview and recheck
 * each record when the user approves. `readInput` builds the read input from one record id.
 */
export interface ScopeHint {
  /** Plural noun for the preview ("tasks"). */
  noun?: string
  /** Overrides generic target extraction. Pure, from validated args. */
  targets?: (args: any) => string[] // eslint-disable-line @typescript-eslint/no-explicit-any
  describe?: {
    readActionId: string
    readInput: (id: string) => unknown
    label: (output: any) => string // eslint-disable-line @typescript-eslint/no-explicit-any
    /** False when the record no longer fits the operation (for example it is already closed). Defaults to true. */
    matches?: (output: any) => boolean // eslint-disable-line @typescript-eslint/no-explicit-any
  }
}

export interface Action<I = unknown, O = unknown> {
  id: string
  moduleId: string
  name: string
  description: string
  input: Schema<I>
  output: Schema<O>
  effects: readonly Effect[]
  verify?: VerifyHint
  scope?: ScopeHint
  /** Maps an id argument to a read action that finds it by name (for example ownerId to a user lookup). Data for retrieval, not routing. */
  resolvers?: Readonly<Record<string, string>>
  execute: (input: I, context: ExecutionContext) => Promise<O>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyAction = Action<any, any>

export interface ModuleDescriptor {
  id: string
  name: string
  description: string
  actions: readonly AnyAction[]
}

export function defineAction<In extends z.ZodType, Out extends z.ZodType>(a: {
  id: string
  moduleId: string
  name: string
  description: string
  input: In
  output: Out
  effects: readonly Effect[]
  verify?: VerifyHint
  scope?: ScopeHint
  resolvers?: Readonly<Record<string, string>>
  execute: (input: z.output<In>, ctx: ExecutionContext) => Promise<z.input<Out>>
}): Action<z.output<In>, z.output<Out>> {
  return a as unknown as Action<z.output<In>, z.output<Out>>
}

export function defineModule(m: ModuleDescriptor): ModuleDescriptor {
  return m
}

/** Handlers throw this for expected domain outcomes. The message is client-safe. */
export class ActionError extends Error {
  constructor(
    public reason: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ActionError'
  }
}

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
}

export interface Action<I = unknown, O = unknown> {
  id: string
  moduleId: string
  name: string
  description: string
  input: Schema<I>
  output: Schema<O>
  effects: readonly Effect[]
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

/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP bodies are asserted by path */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { ConfirmService } from '../../../src/agent/confirmService.js'
import type { OperationRepo } from '../../../src/agent/operations.js'
import { type FaultPlan, type FaultRule, createFaultPlan } from '../../../src/agent/recovery/faults.js'
import type { RunControl } from '../../../src/agent/recovery/runControl.js'
import { scopeStepOf } from '../../../src/agent/scope.js'
import type { Plan, RunView } from '../../../src/agent/types.js'
import type { Config } from '../../../src/config.js'
import { DEFAULT_ACTOR } from '../../../src/registry/context.js'
import type { Actor } from '../../../src/registry/types.js'
import { seedDataDir } from '../../../src/storage/seed.js'
import type { ActorResolver } from '../../../src/agent/confirmService.js'
import { type TestApp, sharedRegistry, tempDir } from '../../helpers.js'
import { startAppWith } from './start.js'

export interface Services {
  confirm: ConfirmService
  ops: OperationRepo
  control: RunControl
  executor: import('../../../src/agent/executor.js').Executor
  contexts: import('../../../src/agent/context.js').ContextRepo
  confirmations: import('../../../src/agent/confirmations.js').ConfirmationRepo
}
export interface World {
  t: TestApp
  faults: FaultPlan
  sleeps: number[]
  svc: Services
  /** Number of M01.A07 handler dispatches so far. */
  writes(): number
  /** Creates a conversation owned by `actor` and a held plan with one owner change per contact. Returns what approve needs. */
  holdBatch(ids: string[], opts?: { conversationId?: string; owner?: string; actor?: Actor; stepIds?: (i: number) => string; extra?: Plan['steps'] }): Promise<Held>
  post(url: string, payload?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any }>
  get(url: string): Promise<{ status: number; body: any }>
  close(): Promise<void>
}
export interface Held {
  conversationId: string
  confirmationId: string
  token: string
  plan: Plan
}

export const WRITE = 'M01.A07'

export async function bootWorld(opts: { dir?: string; rules?: FaultRule[]; config?: Partial<Config>; actorOf?: ActorResolver } = {}): Promise<World> {
  const dir = opts.dir ?? tempDir()
  if (!opts.dir) seedDataDir(dir)
  const faults = createFaultPlan(opts.rules ?? [])
  const sleeps: number[] = []
  const registry = await sharedRegistry()
  const t = await startAppWith({ dir, faults, sleeps, config: opts.config, actorOf: opts.actorOf })
  const svc = (t.app as FastifyInstance & { askai: Services }).askai
  const post = async (url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await t.app.inject({ method: 'POST', url, payload: (payload ?? {}) as object, headers })
    return { status: res.statusCode, body: res.json() }
  }
  const get = async (url: string) => {
    const res = await t.app.inject({ method: 'GET', url })
    return { status: res.statusCode, body: res.json() }
  }
  return {
    t,
    faults,
    sleeps,
    svc,
    writes: () => faults.dispatchCount.get(WRITE) ?? 0,
    post,
    get,
    close: () => t.close(),
    async holdBatch(ids, o = {}) {
      const actor = o.actor ?? DEFAULT_ACTOR
      const conversationId = o.conversationId ?? `conv-${randomUUID()}`
      const now = '2026-01-05T09:00:00.000Z'
      if (!t.db.get('SELECT 1 FROM conversations WHERE id = ?', conversationId)) t.db.run('INSERT INTO conversations (id, created_at, updated_at, actor_id) VALUES (?, ?, ?, ?)', conversationId, now, now, actor.id)
      const steps = ids.map((id, i) => ({ id: o.stepIds ? o.stepIds(i) : `s${i + 1}`, actionId: WRITE, args: { id, ownerId: o.owner ?? 'u-rep-eli' } as Record<string, unknown>, dependsOn: [] as string[] }))
      const plan: Plan = { kind: 'plan', steps: [...steps, ...(o.extra ?? [])] }
      const scope = (plan.steps ?? []).map((s) => scopeStepOf(registry.get(s.actionId) as never, s, s.args))
      const ctx = t.db.get<{ revision: number }>('SELECT revision FROM conversation_context WHERE conversation_id = ?', conversationId)
      const prepared = await svc.confirm.prepare({ conversationId, actor, revision: ctx?.revision ?? 0, requestId: `seed-${conversationId}`, held: { plan, scope } })
      prepared.persist()
      return { conversationId, confirmationId: prepared.view.id, token: prepared.view.token as string, plan }
    },
  }
}

export const approve = (w: World, h: Held) => w.post(`/api/confirmations/${h.confirmationId}/approve`, { conversationId: h.conversationId, token: h.token })
export const retry = (w: World, h: Held) => w.post(`/api/confirmations/${h.confirmationId}/retry-failed`, { conversationId: h.conversationId })

/** Contact ids in the seed, sorted. */
export const contactIds = (w: World): string[] => w.t.db.all<{ id: string }>('SELECT id FROM contacts ORDER BY id').map((r) => r.id)
export const ownerOf = (w: World, id: string): string | null => w.t.db.get<{ owner_id: string | null }>('SELECT owner_id FROM contacts WHERE id = ?', id)?.owner_id ?? null
export const ownedBy = (w: World, owner: string): number => w.t.db.get<{ n: number }>('SELECT COUNT(*) n FROM contacts WHERE owner_id = ?', owner)!.n
export const opRows = (w: World, confirmationId: string) => w.t.db.all<{ op_key: string; status: string }>('SELECT op_key, status FROM agent_operations WHERE confirmation_id = ?', confirmationId)
export type { RunView }

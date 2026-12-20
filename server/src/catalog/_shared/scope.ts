import { createHash } from 'node:crypto'
import type { ExecutionContext } from '../../registry/types.js'
import type { IdGenerator } from '../../runtime.js'
import type { Db } from '../../storage/db.js'
import { type Repos, createRepos } from '../../storage/repos/index.js'

/** Everything a handler needs, bound to the caller's workspace. */
export interface Scope {
  readonly ctx: ExecutionContext
  readonly repos: Repos
  readonly db: Db
  /** The caller's workspace id. Raw SQL must always filter by it. */
  readonly ws: string
  /** Deterministic ids derived from the request id. */
  newId(prefix: string): string
  now(): string
  tx<T>(fn: () => T): T
}

const cache = new WeakMap<ExecutionContext, Scope>()

/** The single place that turns an execution context into workspace-scoped storage access. */
export function withScope(ctx: ExecutionContext): Scope {
  const hit = cache.get(ctx)
  if (hit) return hit
  let n = 0
  const newId = (prefix: string): string =>
    `${prefix}-${createHash('sha1').update(`${ctx.requestId}:${++n}`).digest('hex').slice(0, 12)}`
  const ids: IdGenerator = { next: () => newId('id') }
  const repos = createRepos(ctx.storage, ctx.clock, ids, ctx.workspace.id)
  const scope: Scope = {
    ctx,
    repos,
    db: ctx.storage,
    ws: ctx.workspace.id,
    newId,
    now: () => ctx.clock.now().toISOString(),
    tx: (fn) => repos.transaction(fn),
  }
  cache.set(ctx, scope)
  return scope
}

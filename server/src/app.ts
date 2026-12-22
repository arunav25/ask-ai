import { existsSync } from 'node:fs'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify'
import { pino } from 'pino'
import { createAgent } from './agent/agent.js'
import { type ActorResolver, createConfirmService, defaultActorResolver } from './agent/confirmService.js'
import { createConfirmationRepo } from './agent/confirmations.js'
import { createTurnLock } from './agent/turnLock.js'
import { confirmationsRoute } from './http/routes/confirmations.js'
import { createContextRepo } from './agent/context.js'
import { createExecutor } from './agent/executor.js'
import type { FaultPlan } from './agent/recovery/faults.js'
import type { Sleep } from './agent/recovery/policy.js'
import { createRunControl, recoveryFromConfig } from './agent/recovery/runControl.js'
import { createOperationRepo } from './agent/operations.js'
import { createPlanner } from './agent/planner.js'
import { createLexicalRetriever } from './agent/retrieval.js'
import { createCatalogCache } from './agent/improved/catalogCache.js'
import { createContextRetriever } from './agent/improved/contextRetriever.js'
import { createReadCache } from './agent/improved/dataCache.js'
import { resolveFlags } from './agent/improved/flags.js'
import { createTraceRepo } from './agent/trace.js'
import { createChatService } from './chat/chatService.js'
import { createTurnRegistry } from './chat/turnRegistry.js'
import { type SseHooks } from './http/sse.js'
import { turnsRoute } from './http/routes/turns.js'
import type { Config } from './config.js'
import { registerErrorHandlers } from './http/errorHandler.js'
import { chatRoute } from './http/routes/chat.js'
import { benchmarksRoute } from './http/routes/benchmarks.js'
import { benchmarksLiveRoute } from './http/routes/benchmarksLive.js'
import { conversationsRoute } from './http/routes/conversations.js'
import { healthRoute } from './http/routes/health.js'
import { tracesRoute } from './http/routes/traces.js'
import { createLlmLedger } from './llm/ledger.js'
import { createLlm } from './llm/provider.js'
import type { Scheduler } from './llm/scheduler.js'
import type { LlmProvider } from './llm/types.js'
import { loggerOptions } from './logger.js'
import { createDispatcher, loadRegistry } from './registry/index.js'
import type { Registry } from './registry/index.js'
import type { Workspace } from './registry/types.js'
import { type Clock, type IdGenerator, systemClock, uuidGenerator } from './runtime.js'
import { createConversationRepo } from './storage/conversationRepo.js'
import type { Db } from './storage/db.js'
import { readVersion } from './version.js'

export interface AppDeps {
  config: Config
  db: Db
  clock?: Clock
  ids?: IdGenerator
  /** Action registry. Loaded from the catalog when absent. */
  registry?: Registry
  /** Raw provider. It is wrapped with timeout, retry and repair. */
  provider?: LlmProvider
  /** Clock and timers for the resilience layer. Tests pass a manual scheduler. */
  scheduler?: Scheduler
  /** Benchmark runs only: awaited before every provider attempt (rate limit, run-wide stop). */
  llmGate?: (signal?: AbortSignal) => Promise<void>
  /** Directory with the built web app. null disables static serving. */
  webRoot?: string | null
  /** The report that GET /api/benchmarks/latest serves. Tests only. */
  benchmarkFile?: string
  /** The folder of committed live runs that GET /api/benchmarks/live reads. Tests only. */
  benchmarkLiveDir?: string
  /** Receives log lines instead of stdout. Used by tests. */
  logStream?: Writable
  /** Who is calling. Tests inject other actors. */
  actorOf?: ActorResolver
  /** Test-only fault hooks for streams. Inert when absent. */
  sseHooks?: SseHooks
  /** Test-only fault injection for handlers. `buildApp` refuses it in production. */
  faults?: FaultPlan
  /** Test-only wait between retries. Defaults to real timers. */
  retrySleep?: Sleep
  /** Test-only. Exposes the internal services on `app.askai` so tests can seed state. */
  exposeServices?: boolean
  /** The workspace of every turn and confirmed run. Defaults to the default workspace. */
  workspace?: Workspace
}

const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"

export const defaultBenchmarkFile = (): string => fileURLToPath(new URL('../../docs/benchmarks/latest.json', import.meta.url))
export const defaultBenchmarkLiveDir = (): string => fileURLToPath(new URL('../../docs/evidence/bench-live', import.meta.url))
export const defaultWebRoot = (): string => fileURLToPath(new URL('../../web/dist', import.meta.url))

/** Builds the app without listening. The caller owns and closes the Db. */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps
  const opts = loggerOptions(config.LOG_LEVEL)
  const app: FastifyInstance = Fastify({
    loggerInstance: (deps.logStream ? pino(opts, deps.logStream) : pino(opts)) as FastifyBaseLogger,
    bodyLimit: 32 * 1024,
    forceCloseConnections: 'idle',
  })
  const clock = deps.clock ?? systemClock
  const ids = deps.ids ?? uuidGenerator
  const repo = createConversationRepo(db, clock, ids)
  const llm = createLlm(config, { provider: deps.provider, scheduler: deps.scheduler, beforeAttempt: deps.llmGate })
  const ledger = createLlmLedger(db, clock)
  const registry = deps.registry ?? (await loadRegistry())
  if (deps.faults && process.env.NODE_ENV === 'production') throw new Error('Fault injection is test-only and is refused in production.')
  if (deps.exposeServices && process.env.NODE_ENV === 'production') throw new Error('Service exposure is test-only and is refused in production.')
  const dispatcher = createDispatcher({ registry, log: app.log, requireConfirmation: true, faults: deps.faults })
  const control = createRunControl()
  const recovery = recoveryFromConfig(config, deps.retrySleep)
  const traces = createTraceRepo(db, clock)
  const lock = createTurnLock()
  const contexts = createContextRepo(db, clock)
  const confirmations = createConfirmationRepo(db, clock)
  const resolved = resolveFlags(config)
  const readCache = createReadCache({ clock, registry, ttlMs: resolved.tuning.cacheTtlMs, maxEntries: resolved.tuning.cacheMaxEntries })
  const ops = createOperationRepo(db, clock)
  const executor = createExecutor({ registry, dispatcher, ops, db, clock, readCache })
  const confirm = createConfirmService({ db, clock, registry, dispatcher, executor, confirmations, contexts, traces, repo, lock, control, recovery, ops, workspace: deps.workspace, cfg: config })
  const actorOf = deps.actorOf ?? defaultActorResolver
  const agent = createAgent({
    db,
    clock,
    registry,
    retriever: createLexicalRetriever(registry),
    planner: createPlanner({ llm, registry }),
    executor,
    recovery,
    contexts,
    traces,
    confirm,
    confirmations,
    improved: { catalog: createCatalogCache(), contextRetriever: createContextRetriever(registry, resolved.tuning), readCache, tuning: resolved.tuning, defaults: resolved.flags },
    cfg: config,
  })
  const chat = createChatService({ db, repo, agent, ids, ledger, lock, control, workspace: deps.workspace, cfg: config, log: (e) => app.log.error(e) })

  const turns = createTurnRegistry({
    db,
    clock,
    repo,
    chat,
    opts: { bufferMax: config.ASK_AI_TURN_BUFFER_MAX, ttlMs: config.ASK_AI_TURN_TTL_MS, maxStreamsPerActor: config.ASK_AI_MAX_STREAMS_PER_ACTOR },
    log: (e) => app.log.error(e),
  })
  turns.markInterruptedOnBoot()

  registerErrorHandlers(app)

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      reply.header('Content-Security-Policy', CSP)
      reply.header('Referrer-Policy', 'no-referrer')
    }
    return payload
  })
  app.addHook('onResponse', async (req, reply) => {
    if (req.url.startsWith('/api/chat') || req.url.startsWith('/api/turns')) {
      req.log.info({ status: reply.statusCode, provider: llm.providerName, ms: Math.round(reply.elapsedTime) }, 'chat')
    }
  })

  healthRoute(app, readVersion())
  chatRoute(app, chat, config.ASK_AI_MAX_MESSAGE_CHARS, actorOf, { turns, heartbeatMs: config.ASK_AI_SSE_HEARTBEAT_MS, hooks: deps.sseHooks })
  turnsRoute(app, turns, actorOf, { heartbeatMs: config.ASK_AI_SSE_HEARTBEAT_MS, hooks: deps.sseHooks })
  confirmationsRoute(app, confirm, repo, actorOf, control)
  if (deps.exposeServices) app.decorate('askai', { confirm, executor, ops, control, contexts, confirmations })
  conversationsRoute(app, repo, actorOf)
  tracesRoute(app, repo, traces, actorOf)
  benchmarksRoute(app, { file: deps.benchmarkFile ?? defaultBenchmarkFile() })
  benchmarksLiveRoute(app, { dir: deps.benchmarkLiveDir ?? defaultBenchmarkLiveDir() })

  const webRoot = deps.webRoot === undefined ? defaultWebRoot() : deps.webRoot
  if (webRoot && existsSync(webRoot)) {
    await app.register(fastifyStatic, {
      root: webRoot,
      setHeaders(res, path) {
        res.header('Cache-Control', path.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable')
      },
    })
  } else if (webRoot !== null) {
    app.log.warn('web build not found; run npm run build. Only the API is served.')
  }
  return app
}

import { existsSync } from 'node:fs'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify'
import { pino } from 'pino'
import { createChatService } from './chat/chatService.js'
import type { Config } from './config.js'
import { registerErrorHandlers } from './http/errorHandler.js'
import { chatRoute } from './http/routes/chat.js'
import { conversationsRoute } from './http/routes/conversations.js'
import { healthRoute } from './http/routes/health.js'
import { createLlmLedger } from './llm/ledger.js'
import { createLlm } from './llm/provider.js'
import type { Scheduler } from './llm/scheduler.js'
import type { LlmProvider } from './llm/types.js'
import { loggerOptions } from './logger.js'
import { type Clock, type IdGenerator, systemClock, uuidGenerator } from './runtime.js'
import { createConversationRepo } from './storage/conversationRepo.js'
import type { Db } from './storage/db.js'
import { readVersion } from './version.js'

export interface AppDeps {
  config: Config
  db: Db
  clock?: Clock
  ids?: IdGenerator
  /** Raw provider. It is wrapped with timeout, retry and repair. */
  provider?: LlmProvider
  /** Clock and timers for the resilience layer. Tests pass a manual scheduler. */
  scheduler?: Scheduler
  /** Directory with the built web app. null disables static serving. */
  webRoot?: string | null
  /** Receives log lines instead of stdout. Used by tests. */
  logStream?: Writable
}

const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"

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
  const llm = createLlm(config, { provider: deps.provider, scheduler: deps.scheduler })
  const ledger = createLlmLedger(db, clock)
  const chat = createChatService({ repo, llm, ids, ledger, cfg: config, log: (e) => app.log.error(e) })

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
    if (req.url.startsWith('/api/chat')) {
      req.log.info({ status: reply.statusCode, provider: llm.providerName, ms: Math.round(reply.elapsedTime) }, 'chat')
    }
  })

  healthRoute(app, readVersion())
  chatRoute(app, chat, config.ASK_AI_MAX_MESSAGE_CHARS)
  conversationsRoute(app, repo)

  const webRoot = deps.webRoot === undefined ? defaultWebRoot() : deps.webRoot
  if (webRoot && existsSync(webRoot)) {
    await app.register(fastifyStatic, {
      root: webRoot,
      setHeaders(res, path) {
        res.setHeader('Cache-Control', path.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable')
      },
    })
  } else if (webRoot !== null) {
    app.log.warn('web build not found; run npm run build. Only the API is served.')
  }
  return app
}

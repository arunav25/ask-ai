// Must stay first: it installs the warning filter before node:sqlite loads.
import './warnings.js'
import { buildApp } from './app.js'
import { ConfigError, formatConfigError, loadConfig } from './config.js'
import { offsetClock } from './e2e/clock.js'
import { loadRegistry } from './registry/index.js'
import { openDb } from './storage/db.js'
import { runMigrations } from './storage/migrate.js'
async function main(): Promise<void> {
  let config
  try {
    config = loadConfig(process.env)
  } catch (e) {
    if (e instanceof ConfigError) {
      process.stderr.write(`${formatConfigError(e)}\n`)
      process.exit(1)
    }
    throw e
  }

  const db = openDb(config.dataDir)
  runMigrations(db)
  const registry = await loadRegistry()
  const app = await buildApp({ config, db, registry, ...(config.ASK_AI_CLOCK_ANCHOR ? { clock: offsetClock(config.ASK_AI_CLOCK_ANCHOR) } : {}) })

  let closing = false
  const shutdown = (signal: string): void => {
    if (closing) return
    closing = true
    app.log.info({ signal }, 'shutting down')
    const force = setTimeout(() => process.exit(1), 10_000)
    force.unref()
    app
      .close()
      .catch((err: unknown) => app.log.error({ err }, 'error while closing'))
      .finally(() => {
        db.close()
        process.exit(0)
      })
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))

  await app.listen({ port: config.PORT, host: config.HOST })
  app.log.info(
    { provider: config.ASK_AI_LLM_PROVIDER, port: config.PORT, host: config.HOST, dataDir: config.dataDir, ...registry.size(), registryVersion: registry.version },
    'ask-ai started',
  )
}

main().catch((err: unknown) => {
  process.stderr.write(`ask-ai: failed to start: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})

/** Drops only the node:sqlite ExperimentalWarning. All other warnings still print. */
export function silenceSqliteWarning(): void {
  const original = process.emitWarning.bind(process)
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    const name = typeof warning === 'string' ? (typeof args[0] === 'string' ? args[0] : (args[0] as { type?: string } | undefined)?.type) : warning.name
    const message = typeof warning === 'string' ? warning : warning.message
    if (name === 'ExperimentalWarning' && message.includes('SQLite')) return
    return (original as (...a: unknown[]) => void)(warning, ...args)
  }) as typeof process.emitWarning
}

silenceSqliteWarning()

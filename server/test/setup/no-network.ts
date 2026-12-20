/**
 * Fail-closed network guard, loaded for every test file through vitest setupFiles.
 * Loopback hosts and unix sockets stay allowed. Everything else throws.
 */
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'

export class NetworkBlockedError extends Error {
  constructor(what: string) {
    super(`network access is blocked in tests (${what}). Use the mock provider or a fake client.`)
    this.name = 'NetworkBlockedError'
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '[::1]'])
const isLoopback = (h: unknown): boolean => typeof h === 'string' && (LOOPBACK.has(h) || h.startsWith('127.'))

function hostOf(args: unknown[]): { host?: unknown; unix: boolean } {
  const [a, b] = args
  if (typeof a === 'number') return { host: typeof b === 'string' ? b : 'localhost', unix: false }
  if (typeof a === 'string') {
    if (a.startsWith('http://') || a.startsWith('https://')) return { host: new URL(a).hostname, unix: false }
    return { unix: true }
  }
  if (a instanceof URL) return { host: a.hostname, unix: false }
  const o = (a ?? {}) as { host?: string; hostname?: string; path?: string; port?: number }
  if (o.path && !o.host && !o.hostname && o.port === undefined) return { unix: true }
  return { host: o.hostname ?? o.host ?? 'localhost', unix: false }
}

function guard<T extends (...args: never[]) => unknown>(target: object, name: string, label: string): void {
  const t = target as Record<string, T>
  const orig = t[name]
  if (typeof orig !== 'function') return
  t[name] = function guarded(this: unknown, ...args: never[]) {
    const { host, unix } = hostOf(args)
    if (!unix && !isLoopback(host)) throw new NetworkBlockedError(`${label} to ${String(host)}`)
    return orig.apply(this, args)
  } as T
}

for (const m of ['request', 'get']) {
  guard(http, m, `http.${m}`)
  guard(https, m, `https.${m}`)
}
for (const m of ['connect', 'createConnection']) guard(net, m, `net.${m}`)
guard(tls, 'connect', 'tls.connect')

const realFetch = globalThis.fetch
if (typeof realFetch === 'function') {
  globalThis.fetch = function guardedFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
    const url = input instanceof Request ? input.url : String(input)
    let host: string
    try {
      host = new URL(url, 'http://localhost').hostname
    } catch {
      host = url
    }
    if (!isLoopback(host)) return Promise.reject(new NetworkBlockedError(`fetch to ${host}`))
    return realFetch(input, init)
  } as typeof fetch
}

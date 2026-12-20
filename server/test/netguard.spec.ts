import { readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('network guard', () => {
  it('blocks external fetch, http and net', async () => {
    await expect(fetch('https://api.anthropic.com/v1/messages')).rejects.toThrow(/network access is blocked/)
    expect(() => http.request('http://example.com/')).toThrow(/network access is blocked/)
    expect(() => net.connect({ host: 'example.com', port: 80 })).toThrow(/network access is blocked/)
    expect(() => net.connect(443, '93.184.216.34')).toThrow(/network access is blocked/)
  })

  it('allows loopback', async () => {
    const server = http.createServer((_q, r) => r.end('ok'))
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res))
    const { port } = server.address() as net.AddressInfo
    const r = await fetch(`http://127.0.0.1:${port}/`)
    expect(await r.text()).toBe('ok')
    await new Promise((res) => server.close(res))
  })

  it('is registered for every vitest project', () => {
    const cfg = readFileSync(join(import.meta.dirname, '../../vitest.config.ts'), 'utf8')
    expect(cfg.match(/server\/test\/setup\/no-network\.ts/g)).toHaveLength(3)
  })
})

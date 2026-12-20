import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetDataDir } from '../src/storage/seed.js'
import { startApp, tempDir } from './helpers.js'

describe('offline guarantee', () => {
  afterEach(() => vi.restoreAllMocks())

  it('a chat turn, seed and reset make no network calls', async () => {
    const boom = () => {
      throw new Error('network call attempted')
    }
    const spies = [
      vi.spyOn(globalThis, 'fetch').mockImplementation(boom),
      vi.spyOn(http, 'request').mockImplementation(boom),
      vi.spyOn(https, 'request').mockImplementation(boom),
      vi.spyOn(net, 'connect').mockImplementation(boom),
    ]
    const t = await startApp()
    const res = await t.app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'hi' } })
    expect(res.statusCode).toBe(200)
    await t.close()
    resetDataDir(tempDir())
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })
})

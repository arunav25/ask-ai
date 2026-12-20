import { describe, expect, it } from 'vitest'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { json, reply, toolCall } from '../../src/llm/mockScript.js'
import { req } from './fixtures.js'

const sig = new AbortController().signal

describe('mock provider', () => {
  it('is deterministic without a script', async () => {
    const p = createMockProvider()
    const a = await p.attempt(req(), sig)
    const b = await p.attempt(req(), sig)
    expect(a).toEqual(b)
    expect(a.output).toEqual({ kind: 'text', text: 'Mock reply #1: you said "hi there"' })
    expect(a.usage.input).toBeGreaterThan(0)
  })

  it('replays the same script identically in two instances', async () => {
    const script = () => [reply('a'), toolCall('lookup', { id: 1 }), json({ ok: true }, { cacheRead: 7 })]
    const run = async () => {
      const p = createMockProvider({ script: script() })
      return [await p.attempt(req(), sig), await p.attempt(req(), sig), await p.attempt(req(), sig)]
    }
    expect(await run()).toEqual(await run())
  })

  it('consumes fixtures in order, matches predicates, and errors when exhausted', async () => {
    const p = createMockProvider({
      script: [{ when: (r) => r.messages[0]!.content === 'b', output: { kind: 'text', text: 'for b' } }, reply('first')],
    })
    expect((await p.attempt(req('a'), sig)).output).toEqual({ kind: 'text', text: 'first' })
    expect((await p.attempt(req('b'), sig)).output).toEqual({ kind: 'text', text: 'for b' })
    expect(p.remaining()).toBe(0)
    await expect(p.attempt(req('c'), sig)).rejects.toMatchObject({ code: 'provider_error', transient: false })
    expect(p.calls).toHaveLength(3)
  })

  it('honours triggers only when asked', async () => {
    await expect(createMockProvider().attempt(req('[[mock:error]]'), sig)).rejects.toMatchObject({ code: 'provider_error', transient: true })
    const off = await createMockProvider({ honorTriggers: false }).attempt(req('[[mock:error]]'), sig)
    expect(off.output).toMatchObject({ kind: 'text' })
  })
})

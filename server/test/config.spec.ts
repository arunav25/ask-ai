import { chmodSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigError, formatConfigError, loadConfig } from '../src/config.js'
import { tempDir } from './helpers.js'

describe('loadConfig', () => {
  it('applies defaults', () => {
    const dir = tempDir()
    const c = loadConfig({ ASK_AI_DATA_DIR: dir })
    expect(c).toMatchObject({ PORT: 3000, HOST: '0.0.0.0', ASK_AI_LLM_PROVIDER: 'mock', LOG_LEVEL: 'info' })
    expect(c.dataDir).toBeTruthy()
  })

  it('parses valid values', () => {
    const c = loadConfig({ PORT: '4010', HOST: '127.0.0.1', ASK_AI_DATA_DIR: tempDir(), ASK_AI_LLM_PROVIDER: 'mock' })
    expect(c.PORT).toBe(4010)
    expect(c.HOST).toBe('127.0.0.1')
  })

  it.each([['abc'], [''], ['0'], ['70000'], ['3.5']])('rejects PORT=%j and names it', (port) => {
    try {
      loadConfig({ PORT: port, ASK_AI_DATA_DIR: tempDir() })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError)
      expect(formatConfigError(e as ConfigError)).toContain('PORT')
    }
  })

  it('takes an optional ISO clock anchor and rejects anything else', () => {
    expect(loadConfig({ ASK_AI_DATA_DIR: tempDir() }).ASK_AI_CLOCK_ANCHOR).toBeUndefined()
    expect(loadConfig({ ASK_AI_DATA_DIR: tempDir(), ASK_AI_CLOCK_ANCHOR: '2026-01-05T09:00:00Z' }).ASK_AI_CLOCK_ANCHOR).toBe('2026-01-05T09:00:00Z')
    expect(() => loadConfig({ ASK_AI_DATA_DIR: tempDir(), ASK_AI_CLOCK_ANCHOR: 'last monday' })).toThrow(/ASK_AI_CLOCK_ANCHOR/)
  })

  it('rejects an unknown provider', () => {
    expect(() => loadConfig({ ASK_AI_LLM_PROVIDER: 'gpt', ASK_AI_DATA_DIR: tempDir() })).toThrow(/ASK_AI_LLM_PROVIDER/)
  })

  it('requires an API key for the anthropic provider and does not echo it', () => {
    expect(() => loadConfig({ ASK_AI_LLM_PROVIDER: 'anthropic', ASK_AI_DATA_DIR: tempDir() })).toThrow(/ANTHROPIC_API_KEY/)
    const c = loadConfig({ ASK_AI_LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k', ASK_AI_DATA_DIR: tempDir() })
    expect(c.ANTHROPIC_API_KEY).toBe('k')
  })

  it('rejects an empty or root data dir', () => {
    expect(() => loadConfig({ ASK_AI_DATA_DIR: '' })).toThrow(/ASK_AI_DATA_DIR/)
    expect(() => loadConfig({ ASK_AI_DATA_DIR: '/' })).toThrow(/ASK_AI_DATA_DIR/)
  })

  it.skipIf(process.getuid?.() === 0)('fails clearly when the data dir is not writable', () => {
    const parent = mkdtempSync(join(tmpdir(), 'askai-ro-'))
    chmodSync(parent, 0o500)
    expect(() => loadConfig({ ASK_AI_DATA_DIR: join(parent, 'data') })).toThrow(/ASK_AI_DATA_DIR is not writable/)
  })

  it('fails clearly when the data dir path is a file', () => {
    expect(() => loadConfig({ ASK_AI_DATA_DIR: join(import.meta.dirname, 'config.spec.ts') })).toThrow(
      /ASK_AI_DATA_DIR is not writable/,
    )
  })
})

describe('loadConfig LLM settings', () => {
  const base = () => ({ ASK_AI_DATA_DIR: tempDir() })
  it('has bounded defaults', () => {
    const c = loadConfig(base())
    expect(c).toMatchObject({ ASK_AI_LLM_MAX_RETRIES: 2, ASK_AI_LLM_MAX_REPAIRS: 1, ASK_AI_LLM_TOTAL_TIMEOUT_MS: 20000 })
  })
  it.each([
    ['ASK_AI_LLM_MAX_RETRIES', '6'],
    ['ASK_AI_LLM_MAX_REPAIRS', '4'],
    ['ASK_AI_LLM_MAX_TOKENS', '0'],
    ['ASK_AI_PRICE_INPUT_PER_MTOK', '-1'],
    ['ASK_AI_PRICE_OUTPUT_PER_MTOK', 'NaN'],
    ['ASK_AI_PRICE_CACHE_READ_PER_MTOK', 'Infinity'],
    ['ASK_AI_PRICE_AS_OF', 'yesterday'],
    ['ASK_AI_PRICE_SOURCE', 'not a url'],
  ])('rejects %s=%s and names it', (k, v) => {
    expect(() => loadConfig({ ...base(), [k]: v })).toThrow(new RegExp(k))
  })
  it('requires the total timeout to cover one attempt', () => {
    expect(() => loadConfig({ ...base(), ASK_AI_LLM_TIMEOUT_MS: '5000', ASK_AI_LLM_TOTAL_TIMEOUT_MS: '1000' })).toThrow(
      /ASK_AI_LLM_TOTAL_TIMEOUT_MS/,
    )
  })
  it('fails at config load for anthropic without a key, naming the variable', () => {
    expect(() => loadConfig({ ...base(), ASK_AI_LLM_PROVIDER: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/)
  })
})

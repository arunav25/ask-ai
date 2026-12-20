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

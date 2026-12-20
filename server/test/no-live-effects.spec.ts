import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { createRepos } from '../src/storage/repos/index.js'
import { seededDb } from './helpers.js'

const root = join(import.meta.dirname, '../src')
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]))
}

describe('no live effects in the data layer', () => {
  it('imports no network or process modules', () => {
    const banned = /node:(http|https|net|dns|child_process|tls)|\bfetch\(/
    for (const f of [...files(join(root, 'storage')), ...files(join(root, 'domain')), ...files(join(root, 'catalog'))]) {
      expect(banned.test(readFileSync(f, 'utf8')), f).toBe(false)
    }
  })
  it('seeds and writes without touching fetch', () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('network call') })
    try {
      const { db } = seededDb()
      const r = createRepos(db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('n'))
      r.emails.insert({ contactId: 'contact-unique-omar', templateId: null, invoiceId: null, kind: 'general', status: 'draft', subject: 's', body: 'b', sentAt: null })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

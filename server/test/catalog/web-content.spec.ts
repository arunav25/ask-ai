import { describe, expect, it } from 'vitest'
import { stateHash } from '../../src/storage/stateHash.js'
import { seedDataDir, resetDataDir } from '../../src/storage/seed.js'
import { openDb } from '../../src/storage/db.js'
import { tempDir } from '../helpers.js'
import { effectsOf, plainHarness } from './harness.js'

const ids = (m: string): string[] => Array.from({ length: 10 }, (_, i) => `${m}.A${String(i + 1).padStart(2, '0')}`)

describe('M35-M39 catalog contract', () => {
  it('registers all 50 actions once, with an effects class', () => {
    for (const m of ['M35', 'M36', 'M37', 'M38', 'M39']) for (const id of ids(m)) expect(effectsOf(id).length, id).toBeGreaterThan(0)
  })
  it('declares external or destructive effects for publishing, takedown, scheduling, links and deletes', () => {
    for (const id of ['M35.A09', 'M36.A09', 'M37.A09', 'M38.A08', 'M38.A09', 'M39.A09']) expect(effectsOf(id), id).toContain('external')
    for (const id of ['M35.A10', 'M37.A10', 'M38.A10']) expect(effectsOf(id), id).toEqual(expect.arrayContaining(['destructive', 'external']))
    for (const id of ['M36.A06', 'M39.A10']) expect(effectsOf(id), id).toContain('destructive')
    for (const id of ['M35.A02', 'M35.A03', 'M36.A02', 'M36.A03', 'M36.A10', 'M37.A02', 'M37.A03', 'M38.A02', 'M38.A03', 'M39.A02', 'M39.A03', 'M39.A08']) expect(effectsOf(id), id).toEqual(['read'])
  })
})

describe('cross-module joins', () => {
  it('funnel step -> landing page -> form -> goal validation', async () => {
    const h = plainHarness()
    const f = await h.ok('M36.A02', { funnelId: 'fn-spring' })
    const page = await h.ok('M37.A02', { pageId: f.steps[0].landingPage.id })
    expect(page.form.id).toBe('form-demo')
    expect(page.funnelSteps[0].stepId).toBe('step-spring-1')
  })
  it('unpublishing a landing page blocks publishing a funnel that uses it', async () => {
    const h = plainHarness()
    await h.ok('M36.A04', { funnelId: 'fn-empty', name: 'Only', landingPageId: 'lp-thanks' })
    await h.ok('M36.A08', { funnelId: 'fn-empty', kind: 'purchase' })
    await h.ok('M37.A10', { pageId: 'lp-thanks' })
    expect((await h.fail('M36.A09', { funnelId: 'fn-empty' })).message).toContain('unpublished page Thank you')
  })
  it('post -> author and asset -> references follow edits', async () => {
    const h = plainHarness()
    await h.ok('M38.A05', { postId: 'post-orphan', authorId: 'u-rep-eli' })
    expect((await h.ok('M38.A02', { postId: 'post-orphan' })).author.name).toBe('Eli Brooks')
    await h.ok('M38.A04', { postId: 'post-orphan', coverAssetId: 'asset-brochure' })
    expect((await h.ok('M39.A08', { assetId: 'asset-brochure' })).references).toEqual([{ kind: 'blog_post', id: 'post-orphan', title: 'Unassigned draft', role: 'cover' }])
    expect((await h.fail('M39.A10', { assetId: 'asset-brochure' })).reason).toBe('asset_in_use')
  })
  it('seeded contacts link to funnel events', () => {
    const h = plainHarness()
    expect(h.db.all('SELECT e.id FROM funnel_events e LEFT JOIN contacts c ON c.id = e.contact_id WHERE c.id IS NULL')).toEqual([])
    expect(h.db.all('PRAGMA foreign_key_check')).toEqual([])
  })
})

describe('seed determinism with web content', () => {
  it('seed twice and reset give the same state hash', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    seedDataDir(b)
    resetDataDir(b)
    seedDataDir(a)
    const hash = (d: string): string => {
      const db = openDb(d)
      try {
        return stateHash(db)
      } finally {
        db.close()
      }
    }
    expect(hash(a)).toBe(hash(b))
  })
})

describe('workspace isolation across M36-M39', () => {
  it('hides rows seeded in the default workspace from another workspace', async () => {
    const other = plainHarness('other')
    expect((await other.fail('M36.A02', { funnelId: 'fn-spring' })).reason).toBe('not_found')
    expect((await other.ok('M36.A03', {})).total).toBe(0)
    expect((await other.fail('M37.A02', { pageId: 'lp-home' })).reason).toBe('not_found')
    expect((await other.fail('M38.A02', { postId: 'post-welcome' })).reason).toBe('not_found')
    expect((await other.ok('M39.A03', {})).total).toBe(0)
  })
})

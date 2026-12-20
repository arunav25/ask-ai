import { describe, expect, it, vi } from 'vitest'
import { type ExecutionContext, createDispatcher, createExecutionContext, loadRegistry } from '../../../src/registry/index.js'
import { isMutating } from '../../../src/registry/ids.js'
import { readTodoCatalog } from '../../../src/registry/todoCatalog.js'
import { fixedClock } from '../../../src/runtime.js'
import { SEED_CLOCK_ISO } from '../../../src/storage/seed.js'
import { seededDb } from '../../helpers.js'

const R = 'read'
const W = 'write'
const D = 'destructive'
const E = 'external'
// One entry per action A01..A10.
const TABLE: Record<string, string[]> = {
  M11: [R, R, W, W, W, W, W, W, R, R].map((x) => x),
  M12: [W, R, E, E, D, R, R, R, W, W],
  M13: [W, R, E, E, D, R, R, R, W, W],
  M14: [W, R, R, W, D, W, W, R, R, W],
}
const EXPECTED = new Map<string, string>()
for (const [m, list] of Object.entries(TABLE)) list.forEach((e, i) => EXPECTED.set(`${m}.A${String(i + 1).padStart(2, '0')}`, e))
// Effects are stored as lists. External and destructive actions also write.
const effectsOf = (e: string): string[] => (e === E || e === D ? [W, e] : [e])

const quiet = { info() {}, warn() {}, error() {} }

describe('M11-M14 catalog contract', () => {
  it('registers all 40 ids once, with the names from TODO.md and compact schemas', async () => {
    const registry = await loadRegistry()
    const todo = readTodoCatalog()
    const mine = registry.list().filter((a) => /^M1[1-4]\./.test(a.id))
    expect(mine.map((a) => a.id).sort()).toEqual([...EXPECTED.keys()].sort())
    expect(mine).toHaveLength(40)
    const seen = new Set<string>()
    for (const a of mine) {
      expect(a.name, a.id).toBe(todo.byId.get(a.id)?.name)
      expect(a.description.length, a.id).toBeLessThanOrEqual(160)
      expect(seen.has(a.description), `${a.id} duplicate description`).toBe(false)
      seen.add(a.description)
      expect(registry.get(a.id)!.fullSchemaBytes, a.id).toBeLessThanOrEqual(3500)
    }
  })

  it('declares the reviewed effects: sends and schedules are external, cancels and archive are destructive, drafts are plain writes', async () => {
    const registry = await loadRegistry()
    for (const [id, e] of EXPECTED) {
      const effects = registry.get(id)!.summary.effects
      expect([...effects].sort(), id).toEqual(effectsOf(e).sort())
      expect(isMutating(effects), id).toBe(e !== R)
    }
    for (const id of ['M12.A01', 'M12.A02', 'M12.A09', 'M13.A01', 'M13.A02', 'M13.A09', 'M14.A09']) expect(registry.get(id)!.summary.effects, id).not.toContain(E)
  })

  it('the dispatcher refuses external and destructive actions without a grant and changes nothing', async () => {
    const registry = await loadRegistry()
    const { db } = seededDb()
    const ctx: ExecutionContext = createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 't' })
    const dispatcher = createDispatcher({ registry, log: quiet, requireConfirmation: true })
    const counts = () => db.all("SELECT (SELECT COUNT(*) FROM emails) e, (SELECT COUNT(*) FROM sms_messages) s, (SELECT COUNT(*) FROM crm_messages) m, (SELECT SUM(version) FROM emails) ev, (SELECT SUM(version) FROM sms_messages) sv, (SELECT SUM(version) FROM message_templates) tv")
    const before = counts()
    const calls: Array<[string, object]> = [
      ['M12.A03', { smsId: 'sms-c-draft' }], ['M12.A04', { smsId: 'sms-c-draft', sendAt: '2026-02-01T00:00:00.000Z' }], ['M12.A05', { smsId: 'sms-c-scheduled' }],
      ['M13.A03', { emailId: 'email-c-draft' }], ['M13.A04', { emailId: 'email-c-draft', sendAt: '2026-02-01T00:00:00.000Z' }], ['M13.A05', { emailId: 'email-c-scheduled' }],
      ['M14.A05', { templateId: 'tpl-c-unreferenced' }],
    ]
    for (const [id, input] of calls) {
      const r = await dispatcher.dispatch(id, input, ctx)
      expect(r.ok, id).toBe(false)
      if (!r.ok) expect(r.error.code, id).toBe('confirmation_required')
    }
    expect(counts()).toEqual(before)
    // Drafting and rendering need no confirmation.
    expect((await dispatcher.dispatch('M13.A01', { contactId: 'contact-comm-ava', subject: 's', body: 'b' }, ctx)).ok).toBe(true)
    expect((await dispatcher.dispatch('M14.A09', { templateId: 'tpl-welcome' }, ctx)).ok).toBe(true)
  })

  it('simulated sends make no network call', async () => {
    const registry = await loadRegistry()
    const { db } = seededDb()
    const ctx = createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 't' })
    const dispatcher = createDispatcher({ registry, log: quiet })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('network call') })
    try {
      expect((await dispatcher.dispatch('M12.A03', { smsId: 'sms-c-draft' }, ctx)).ok).toBe(true)
      expect((await dispatcher.dispatch('M13.A03', { emailId: 'email-c-draft' }, ctx)).ok).toBe(true)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

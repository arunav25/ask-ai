import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { VersionConflictError } from '../../src/domain/errors.js'
import { fail as domainFail, mapStorageErrors } from '../../src/catalog/_shared/core.js'
import { ActionError } from '../../src/registry/index.js'
import { reason, useHarness } from './harness.js'

const effects = (table: string) => Object.fromEntries(table.trim().split('\n').map((l) => { const [id, ...e] = l.trim().split(/\s+/); return [id, e.join(' ')] }))

/** The classification rule: read changes nothing; write is reversible; destructive deletes; external makes something live. */
const EXPECTED = effects(`
M15.A01 write
M15.A02 read
M15.A03 read
M15.A04 write
M15.A05 write
M15.A06 write
M15.A07 write external
M15.A08 write
M15.A09 write external
M15.A10 read
M16.A01 write
M16.A02 read
M16.A03 read
M16.A04 write
M16.A05 write
M16.A06 destructive
M16.A07 read
M16.A08 write external
M16.A09 write
M16.A10 read
M17.A01 write
M17.A02 read
M17.A03 read
M17.A04 write
M17.A05 write
M17.A06 write
M17.A07 write external
M17.A08 write
M17.A09 write
M17.A10 read
M18.A01 write
M18.A02 read
M18.A03 read
M18.A04 write
M18.A05 write
M18.A06 write
M18.A07 write
M18.A08 write external
M18.A09 write
M18.A10 read
M19.A01 write
M19.A02 read
M19.A03 read
M19.A04 write
M19.A05 write
M19.A06 write
M19.A07 write external
M19.A08 write
M19.A09 write
M19.A10 read
`)

describe('M15-M19 catalog shape', () => {
  const h = useHarness()

  it('registers exactly the 50 expected ids once, with the expected effects', () => {
    const ours = h.registry.list().filter((a) => /^M1[5-9]\./.test(a.id))
    expect(ours.map((a) => a.id).sort()).toEqual(Object.keys(EXPECTED).sort())
    for (const a of ours) expect([...a.effects].sort().join(' '), a.id).toBe([...(EXPECTED[a.id] ?? '').split(' ')].sort().join(' '))
  })

  it('workflow publish, trigger enable and every other external action need confirmation (external or destructive)', () => {
    const risky = h.registry.list().filter((a) => /^M1[5-9]\./.test(a.id) && a.effects.some((e) => e === 'external' || e === 'destructive')).map((a) => a.id)
    expect(risky.sort()).toEqual(['M15.A07', 'M15.A09', 'M16.A06', 'M16.A08', 'M17.A07', 'M18.A08', 'M19.A07'])
  })

  it('descriptions are one short sentence and schemas stay small', () => {
    for (const a of h.registry.list().filter((x) => /^M1[5-9]\./.test(x.id))) {
      expect(a.description.length, a.id).toBeLessThanOrEqual(160)
      expect(h.registry.get(a.id)?.fullSchemaBytes, a.id).toBeLessThanOrEqual(4096)
    }
  })

  it('read actions change no table', async () => {
    const reads: Array<[string, unknown]> = [
      ['M15.A02', { campaignId: 'camp-welcome-series' }], ['M15.A03', {}], ['M15.A10', { campaignId: 'camp-welcome-series' }],
      ['M16.A02', { workflowId: 'wf-lead-nurture' }], ['M16.A03', {}], ['M16.A07', { workflowId: 'wf-draft-invalid' }], ['M16.A10', { workflowId: 'wf-lead-nurture' }],
      ['M17.A02', { triggerId: 'trg-new-lead' }], ['M17.A03', {}], ['M17.A10', { triggerId: 'trg-new-lead' }],
      ['M18.A02', { formId: 'form-contact-us' }], ['M18.A03', {}], ['M18.A10', { formId: 'form-contact-us' }],
      ['M19.A02', { surveyId: 'survey-nps' }], ['M19.A03', {}], ['M19.A10', { surveyId: 'survey-nps' }],
    ]
    const before = JSON.stringify(h.db.all('SELECT * FROM sqlite_master'))
    const counts = h.counts()
    for (const [id, input] of reads) await h.ok(id, input)
    expect(h.counts()).toEqual(counts)
    expect(JSON.stringify(h.db.all('SELECT * FROM sqlite_master'))).toBe(before)
    for (const [id] of reads) expect(h.registry.get(id)?.summary.effects).toEqual(['read'])
  })

  it('external actions only write local rows and never touch the network', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('network call') })
    try {
      await h.ok('M15.A09', { campaignId: 'camp-winback' })
      const f = await h.ok('M18.A01', { name: 'Net' })
      await h.ok('M18.A04', { formId: f.id, key: 'a', label: 'a', type: 'text' })
      await h.ok('M18.A08', { formId: f.id })
      await h.ok('M16.A09', { workflowId: 'wf-lead-nurture' })
      await h.ok('M16.A08', { workflowId: 'wf-lead-nurture' })
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('catalog sources import no network or process modules', () => {
    const dir = join(import.meta.dirname, '../../src/catalog')
    const files = readdirSync(dir, { recursive: true, withFileTypes: false }).map(String).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThanOrEqual(6)
    for (const f of files) expect(/node:(http|https|net|dns|child_process|tls)|\bfetch\(/.test(readFileSync(join(dir, f), 'utf8')), f).toBe(false)
  })
})

describe('M15-M19 cross-module joins and scoping', () => {
  const h = useHarness()

  it('a trigger test reads workflow state: pausing the workflow changes the result', async () => {
    const run = () => h.ok('M17.A09', { triggerId: 'trg-new-lead', sampleEvent: { source: 'facebook' } })
    expect((await run()).wouldRunWorkflowId).toBe('wf-lead-nurture')
    await h.ok('M16.A09', { workflowId: 'wf-lead-nurture' })
    expect((await run()).wouldRunWorkflowId).toBeNull()
  })

  it('a campaign audience reads contacts: archiving a contact removes them from recipients', async () => {
    const x = await h.ok('M15.A01', { name: 'Join', channel: 'email' })
    await h.ok('M15.A04', { campaignId: x.id, contactIds: ['contact-sarah-chen', 'contact-sarah-okafor'] })
    await h.ok('M15.A05', { campaignId: x.id, templateId: 'tpl-welcome', channel: 'email' })
    await h.ok('M15.A06', { campaignId: x.id, startsAt: '2026-02-01T10:00:00.000Z' })
    h.db.run('UPDATE contacts SET archived = 1 WHERE id = ?', 'contact-sarah-okafor')
    expect(await h.ok('M15.A07', { campaignId: x.id })).toMatchObject({ recipients: 1, skippedOptOut: 1 })
  })

  it('submissions and responses keep their contact link readable through a second module', async () => {
    const s = await h.ok('M19.A09', { surveyId: 'survey-nps', contactId: 'contact-sarah-okafor', answers: { score: 4 } })
    const row = h.db.get<{ contact_id: string }>('SELECT contact_id FROM survey_responses WHERE id = ?', s.responseId)
    expect(row?.contact_id).toBe('contact-sarah-okafor')
    expect(h.db.get('SELECT 1 FROM contacts WHERE id = ?', row?.contact_id ?? '')).toBeTruthy()
  })

  it('another workspace cannot see or reference default-workspace records', async () => {
    const other = h.otherWorkspace()
    const camp = await h.run('M15.A01', { name: 'Theirs', channel: 'email' }, other)
    expect(camp.ok).toBe(true)
    if (!camp.ok) return
    const id = (camp.output as { id: string }).id
    const audience = await h.run('M15.A04', { campaignId: id, contactIds: ['contact-sarah-chen'] }, other)
    expect(audience.ok === false && audience.error.reason).toBe('not_found')
    const step = await h.run('M15.A05', { campaignId: id, templateId: 'tpl-welcome', channel: 'email' }, other)
    expect(step.ok === false && step.error.reason).toBe('not_found')
    const trig = await h.run('M17.A01', { name: 't', eventType: 'tag_added', workflowId: 'wf-lead-nurture' }, other)
    expect(trig.ok === false && trig.error.reason).toBe('not_found')
    expect(((await h.run('M16.A03', {}, other)) as { output: { total: number } }).output.total).toBe(0)
    expect(((await h.run('M15.A03', {}, other)) as { output: { total: number } }).output.total).toBe(1)
    // And the default workspace does not see theirs.
    expect(reason(await h.fail('M15.A02', { campaignId: id }))).toBe('not_found')
  })

  it('two updates with the same expected version: exactly one wins', async () => {
    const w = await h.ok('M16.A01', { name: 'Race' })
    const s = await h.ok('M16.A04', { workflowId: w.id, type: 'wait', config: { hours: 1 } })
    const [a, b] = await Promise.all([2, 3].map((hours) => h.run('M16.A05', { workflowId: w.id, stepId: s.id, expectedVersion: s.version, config: { hours } })))
    expect([a?.ok, b?.ok].sort()).toEqual([false, true])
    const loser = a?.ok ? b : a
    expect(loser?.ok === false && loser.error.reason).toBe('version_conflict')
  })
})

describe('shared helpers', () => {
  it('maps storage errors to typed domain errors and passes others through', () => {
    const e = (fn: () => unknown) => { try { fn() } catch (x) { return x } }
    const conflict = e(() => mapStorageErrors(() => { throw new VersionConflictError('t', 'i', 1, 2) })) as ActionError
    expect(conflict).toBeInstanceOf(ActionError)
    expect(conflict).toMatchObject({ reason: 'version_conflict', details: { expected: 1, actual: 2 } })
    expect(e(() => mapStorageErrors(() => { throw new TypeError('x') }))).toBeInstanceOf(TypeError)
    expect(e(() => domainFail('limit_exceeded', 'too many'))).toMatchObject({ reason: 'limit_exceeded' })
  })
})

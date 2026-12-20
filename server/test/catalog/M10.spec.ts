import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Harness, catalogHarness } from './_harness.js'

let h: Harness
beforeEach(async () => { h = await catalogHarness() })
afterEach(() => h.close())

const mkText = (over: Record<string, unknown> = {}) => h.ok('M10.A01', { module: 'contacts', key: 'nickname', label: 'Nickname', type: 'text', ...over })
const mkDrop = () => h.ok('M10.A01', { module: 'tasks', key: 'kind', label: 'Kind', type: 'dropdown', options: [{ value: 'call', label: 'Call' }] })
const set = (fieldId: string, entityId: string, value: unknown) => h.ok('M10.A09', { fieldId, entityId, value })

describe('M10 custom fields', () => {
  it('M10.A01 smoke: creates text and dropdown fields that read back', async () => {
    const t = await mkText({ help: 'Preferred name' })
    expect(t).toMatchObject({ key: 'nickname', type: 'text', help: 'Preferred name', archived: false, options: [], valueCount: 0, version: 1 })
    const d = await mkDrop()
    expect(h.repos().customFieldDefs.getOrThrow(d.id).optionsJson).toBe('[{"value":"call","label":"Call","retired":false}]')
  })
  it('M10.A01 invalid: bad key, bad type, dropdown without options, options on text, duplicate key', async () => {
    await h.invalid('M10.A01', { module: 'contacts', key: 'Bad Key', label: 'x', type: 'text' }, 'key')
    await h.invalid('M10.A01', { module: 'contacts', key: 'k', label: 'x', type: 'blob' }, 'type')
    await h.reason('M10.A01', { module: 'contacts', key: 'k', label: 'x', type: 'dropdown' }, 'invalid_input')
    await h.reason('M10.A01', { module: 'contacts', key: 'k', label: 'x', type: 'dropdown', options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] }, 'invalid_input')
    await h.reason('M10.A01', { module: 'contacts', key: 'k', label: 'x', type: 'text', options: [{ value: 'a', label: 'A' }] }, 'invalid_input')
    const e = await h.reason('M10.A01', { module: 'contacts', key: 'lifecycle', label: 'x', type: 'text' }, 'duplicate')
    expect(e.message).toContain('cf-contact-lifecycle')
  })

  it('M10.A02 smoke: gets a seeded field with options and value count', async () => {
    const out = await h.ok('M10.A02', { id: 'cf-contact-lifecycle' })
    expect(out).toMatchObject({ module: 'contacts', type: 'dropdown', valueCount: 3 })
    expect(out.options.find((o: { value: string }) => o.value === 'churned').retired).toBe(true)
    expect((await h.ok('M10.A02', { id: 'cf-company-employees' })).validation).toEqual({ min: 1, integer: true })
  })
  it('M10.A02 invalid: bad id, unknown id, other workspace', async () => {
    await h.invalid('M10.A02', {}, 'id')
    await h.reason('M10.A02', { id: 'cf-nope' }, 'not_found')
    await h.reason('M10.A02', { id: 'cf-contact-lifecycle' }, 'not_found', h.otherWorkspace())
  })

  it('M10.A03 smoke: lists per module, hides archived by default, empty module is empty', async () => {
    const c = await h.ok('M10.A03', { module: 'contacts' })
    expect(c.items.map((i: { key: string }) => i.key)).toEqual(['lifecycle', 'linkedin'])
    expect(await h.ok('M10.A03', { module: 'leads' })).toMatchObject({ items: [], total: 0 })
    await h.ok('M10.A10', { id: 'cf-contact-linkedin' })
    expect((await h.ok('M10.A03', { module: 'contacts' })).total).toBe(1)
    expect((await h.ok('M10.A03', { module: 'contacts', includeArchived: true })).total).toBe(2)
  })
  it('M10.A03 invalid: module is required', async () => {
    await h.invalid('M10.A03', {}, 'module')
    await h.invalid('M10.A03', { module: 'contacts', limit: 500 }, 'limit')
  })

  it('M10.A04 smoke: renames the label, key stays', async () => {
    const out = await h.ok('M10.A04', { id: 'cf-contact-linkedin', label: 'LinkedIn profile' })
    expect(out).toMatchObject({ label: 'LinkedIn profile', key: 'linkedin', version: 2 })
    expect(h.repos().customFieldDefs.getOrThrow('cf-contact-linkedin').label).toBe('LinkedIn profile')
  })
  it('M10.A04 invalid: empty label, unknown id, stale version', async () => {
    await h.invalid('M10.A04', { id: 'cf-contact-linkedin', label: ' ' }, 'label')
    await h.reason('M10.A04', { id: 'cf-nope', label: 'x' }, 'not_found')
    await h.reason('M10.A04', { id: 'cf-contact-linkedin', label: 'x', expectedVersion: 4 }, 'version_conflict')
    expect(h.repos().customFieldDefs.getOrThrow('cf-contact-linkedin').version).toBe(1)
  })

  it('M10.A05 smoke: sets and clears help text', async () => {
    expect((await h.ok('M10.A05', { id: 'cf-contact-linkedin', help: 'Profile URL' })).help).toBe('Profile URL')
    expect((await h.ok('M10.A05', { id: 'cf-contact-linkedin', help: null })).help).toBeNull()
    expect(h.repos().customFieldDefs.getOrThrow('cf-contact-linkedin').help).toBeNull()
  })
  it('M10.A05 invalid: missing help, unknown id', async () => {
    await h.invalid('M10.A05', { id: 'cf-contact-linkedin' }, 'help')
    await h.reason('M10.A05', { id: 'cf-nope', help: 'x' }, 'not_found')
    await h.reason('M10.A05', { id: 'cf-contact-linkedin', help: 'x', expectedVersion: 7 }, 'version_conflict')
  })

  it('M10.A06 smoke: sets rules that then apply to new values', async () => {
    const t = await mkText()
    const out = await h.ok('M10.A06', { id: t.id, rules: { minLength: 3, maxLength: 5 } })
    expect(out.validation).toEqual({ minLength: 3, maxLength: 5 })
    await h.reason('M10.A09', { fieldId: t.id, entityId: 'contact-sarah-chen', value: 'ab' }, 'invalid_input')
    expect((await set(t.id, 'contact-sarah-chen', 'abcd')).value).toBe('abcd')
  })
  it('M10.A06 invalid: wrong rule for type, bad regex, min>max, rules existing values break, stale version', async () => {
    await h.invalid('M10.A06', { id: 'cf-company-employees', rules: { bogus: 1 } }, 'rules')
    await h.reason('M10.A06', { id: 'cf-company-employees', rules: { pattern: 'x' } }, 'invalid_input')
    await h.reason('M10.A06', { id: 'cf-contact-lifecycle', rules: { minLength: 1 } }, 'invalid_input')
    await h.reason('M10.A06', { id: 'cf-contact-linkedin', rules: { pattern: '(' } }, 'invalid_input')
    await h.reason('M10.A06', { id: 'cf-company-employees', rules: { min: 10, max: 5 } }, 'invalid_input')
    await h.reason('M10.A06', { id: 'cf-company-employees', rules: { min: '2026-01-01' } }, 'invalid_input')
    const e = await h.reason('M10.A06', { id: 'cf-company-employees', rules: { min: 500 } }, 'invalid_state')
    expect(e.message).toContain('1 stored value')
    expect(h.repos().customFieldDefs.getOrThrow('cf-company-employees').validationJson).toBe('{"min":1,"integer":true}')
    await h.reason('M10.A06', { id: 'cf-company-employees', rules: { min: 1 }, expectedVersion: 3 }, 'version_conflict')
  })

  it('M10.A07 smoke: adds an option that can then be used', async () => {
    const d = await mkDrop()
    const out = await h.ok('M10.A07', { id: d.id, option: { value: 'email', label: 'Email' } })
    expect(out.options.map((o: { value: string }) => o.value)).toEqual(['call', 'email'])
    expect((await set(d.id, 'task-chen-call', 'email')).value).toBe('email')
  })
  it('M10.A07 invalid: bad option, duplicate option, non-dropdown, stale version', async () => {
    await h.invalid('M10.A07', { id: 'cf-contact-lifecycle', option: { value: '' , label: 'x' } }, 'option.value')
    await h.reason('M10.A07', { id: 'cf-contact-lifecycle', option: { value: 'lead', label: 'Lead again' } }, 'duplicate')
    await h.reason('M10.A07', { id: 'cf-contact-linkedin', option: { value: 'a', label: 'A' } }, 'invalid_state')
    await h.reason('M10.A07', { id: 'cf-contact-lifecycle', option: { value: 'a', label: 'A' }, expectedVersion: 8 }, 'version_conflict')
  })

  it('M10.A08 smoke: retired options stay readable but refuse new values', async () => {
    const out = await h.ok('M10.A08', { id: 'cf-contact-lifecycle', value: 'customer' })
    expect(out.options.find((o: { value: string }) => o.value === 'customer').retired).toBe(true)
    expect(h.repos().customFieldValues.find({ fieldId: 'cf-contact-lifecycle', entityId: 'contact-sarah-chen' })?.valueText).toBe('customer')
    await h.reason('M10.A09', { fieldId: 'cf-contact-lifecycle', entityId: 'contact-unique-omar', value: 'customer' }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-contact-lifecycle', entityId: 'contact-unique-omar', value: 'churned' }, 'invalid_input')
  })
  it('M10.A08 invalid: unknown option, non-dropdown, missing value', async () => {
    await h.invalid('M10.A08', { id: 'cf-contact-lifecycle' }, 'value')
    await h.reason('M10.A08', { id: 'cf-contact-lifecycle', value: 'nope' }, 'not_found')
    await h.reason('M10.A08', { id: 'cf-contact-linkedin', value: 'x' }, 'invalid_state')
    await h.reason('M10.A08', { id: 'cf-contact-lifecycle', value: 'lead', expectedVersion: 8 }, 'version_conflict')
  })

  it('M10.A09 smoke: validates per type and stores canonical text', async () => {
    expect(await set('cf-company-employees', 'co-initech', 40)).toMatchObject({ value: 40, entityType: 'company' })
    expect(h.repos().customFieldValues.find({ fieldId: 'cf-company-employees', entityId: 'co-initech' })?.valueText).toBe('40')
    expect((await set('cf-opp-renewal', 'opp-initech-renewal', '2026-12-31')).value).toBe('2026-12-31')
    expect((await set('cf-contact-lifecycle', 'contact-sarah-okafor', 'customer')).value).toBe('customer')
    expect(h.repos().customFieldValues.find({ fieldId: 'cf-contact-lifecycle', entityId: 'contact-sarah-okafor' })?.valueText).toBe('customer')
    expect(h.repos().customFieldValues.count({ fieldId: 'cf-contact-lifecycle' })).toBe(3)
    const b = await h.ok('M10.A01', { module: 'leads', key: 'vip', label: 'VIP', type: 'boolean' })
    expect((await set(b.id, 'lead-okafor', true)).value).toBe(true)
    expect(h.repos().customFieldValues.find({ fieldId: b.id })?.valueText).toBe('true')
  })
  it('M10.A09 smoke: null clears the value', async () => {
    expect((await set('cf-company-employees', 'co-acme', null)).value).toBeNull()
    expect(h.repos().customFieldValues.find({ fieldId: 'cf-company-employees', entityId: 'co-acme' })).toBeUndefined()
    expect((await set('cf-company-employees', 'co-acme', null)).value).toBeNull()
  })
  it('M10.A09 invalid: wrong types and rule breaks, unknown record or field, wrong module, archived', async () => {
    await h.invalid('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-acme', value: { a: 1 } }, 'value')
    await h.invalid('M10.A09', { fieldId: 'cf-company-employees', value: 1 }, 'entityId')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-acme', value: 'many' }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-acme', value: 1.5 }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-acme', value: 0 }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-opp-renewal', entityId: 'opp-chen-acme', value: '2026-02-30' }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-contact-linkedin', entityId: 'contact-sarah-chen', value: 'http://evil.example.com' }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-contact-lifecycle', entityId: 'contact-sarah-chen', value: 'nope' }, 'invalid_input')
    await h.reason('M10.A09', { fieldId: 'cf-nope', entityId: 'co-acme', value: 1 }, 'not_found')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-missing', value: 1 }, 'invalid_reference')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'contact-sarah-chen', value: 1 }, 'invalid_reference')
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-acme', value: 1 }, 'not_found', h.otherWorkspace())
    await h.ok('M10.A10', { id: 'cf-company-employees' })
    await h.reason('M10.A09', { fieldId: 'cf-company-employees', entityId: 'co-initech', value: 5 }, 'invalid_state')
  })

  it('M10.A10 smoke: archives the field and keeps its values; effects are destructive', async () => {
    const out = await h.ok('M10.A10', { id: 'cf-company-employees' })
    expect(out).toMatchObject({ archived: true, valueCount: 2, version: 2 })
    expect(h.repos().customFieldValues.count({ fieldId: 'cf-company-employees' })).toBe(2)
    const r = await h.dispatcher.dispatch('M10.A10', { id: 'cf-opp-renewal' }, h.ctx())
    expect(r.meta.effects).toEqual(['destructive'])
  })
  it('M10.A10 invalid: bad id, unknown id, stale version', async () => {
    await h.invalid('M10.A10', { id: '' }, 'id')
    await h.reason('M10.A10', { id: 'cf-nope' }, 'not_found')
    await h.reason('M10.A10', { id: 'cf-company-employees', expectedVersion: 2 }, 'version_conflict')
    expect(h.repos().customFieldDefs.getOrThrow('cf-company-employees').archived).toBe(false)
  })
})

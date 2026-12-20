import { describe, expect, it } from 'vitest'
import { MAX_ALLOWLIST, MIN_REASON_CHARS, classify, isEmptyOutput } from './placeholder.js'

const base = { effects: ['read'] as const, inputA: { id: 'a' }, inputB: { id: 'b' }, mutated: false }

describe('placeholder detector', () => {
  it('passes a handler whose output follows its input', () => {
    expect(classify({ ...base, outA: { id: 'a' }, outB: { id: 'b' } })).toEqual({ kind: 'ok' })
  })
  it('flags a handler that returns the same output for different inputs', () => {
    expect(classify({ ...base, outA: { ok: true }, outB: { ok: true } })).toEqual({ kind: 'placeholder', rule: 'same_output' })
  })
  it('flags empty outputs', () => {
    for (const out of [{}, [], null, { items: [], note: null, flag: false }]) expect(classify({ ...base, outA: out, outB: out })).toEqual({ kind: 'placeholder', rule: 'empty_output' })
    expect(isEmptyOutput({ total: 0, items: [] })).toBe(false)
  })
  it('flags a mutating handler that changes no state', () => {
    expect(classify({ ...base, effects: ['write'], outA: { id: 'a' }, outB: { id: 'b' }, mutated: false })).toEqual({ kind: 'placeholder', rule: 'no_state_change' })
    expect(classify({ ...base, effects: ['write'], outA: { id: 'a' }, outB: { id: 'b' }, mutated: true })).toEqual({ kind: 'ok' })
  })
  it('flags a missing second input unless the handler rejects unknown ids', () => {
    expect(classify({ ...base, outA: { id: 'a' }, outB: undefined, inputB: undefined })).toEqual({ kind: 'placeholder', rule: 'no_variant' })
    expect(classify({ ...base, outA: { id: 'a' }, outB: undefined, inputB: undefined, unknownIdRejected: true })).toEqual({ kind: 'ok' })
  })
  it('lists a justified constant output as allowed, not as a pass', () => {
    const reason = 'The answer is the same for every record by design.'
    expect(classify({ ...base, outA: { ok: true }, outB: { ok: true }, allowSameOutput: reason })).toEqual({ kind: 'allowed', reason })
  })
  it('does not flag equal outputs when the inputs are equal too', () => {
    expect(classify({ ...base, inputB: base.inputA, outA: { ok: true }, outB: { ok: true } })).toEqual({ kind: 'ok' })
  })
  it('keeps the exception cap and minimum reason length sensible', () => {
    expect(MAX_ALLOWLIST).toBeLessThanOrEqual(15)
    expect(MIN_REASON_CHARS).toBeGreaterThanOrEqual(20)
  })
})

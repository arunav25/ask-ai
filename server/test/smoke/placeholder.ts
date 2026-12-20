import { isDeepStrictEqual } from 'node:util'
import type { Effect } from '../../src/registry/types.js'

export type PlaceholderVerdict = { kind: 'ok' } | { kind: 'allowed'; reason: string } | { kind: 'placeholder'; rule: 'same_output' | 'empty_output' | 'no_state_change' | 'no_variant' }

/** Cap for reviewed exceptions (see overrides.ts). Raising it needs a review decision. */
export const MAX_ALLOWLIST = 15
export const MIN_REASON_CHARS = 20

/** True for `{}`, `[]`, null, or a structure whose every leaf is null, '', false or empty. Zero counts as data. */
export function isEmptyOutput(v: unknown): boolean {
  if (v === null || v === undefined || v === '' || v === false) return true
  if (Array.isArray(v)) return v.every(isEmptyOutput)
  if (typeof v === 'object') return Object.values(v as object).every(isEmptyOutput)
  return false
}

export interface ClassifyInput {
  effects: readonly Effect[]
  outA: unknown
  /** Undefined when no second valid input could be found. */
  outB: unknown
  inputA: unknown
  inputB: unknown
  /** True when any table content changed during run A. */
  mutated: boolean
  allowSameOutput?: string
  /** True when the action refused A with every id replaced by an unknown id: it reads its input. */
  unknownIdRejected?: boolean
}

/**
 * A handler is a placeholder when its result does not depend on its input or its state:
 * the output is empty, two different valid inputs give the same output, or a mutating
 * action leaves the database untouched.
 */
export function classify(p: ClassifyInput): PlaceholderVerdict {
  if (isEmptyOutput(p.outA)) return { kind: 'placeholder', rule: 'empty_output' }
  if (p.effects.some((e) => e !== 'read') && !p.mutated) return { kind: 'placeholder', rule: 'no_state_change' }
  if (p.inputB === undefined && p.unknownIdRejected) return { kind: 'ok' }
  if (p.inputB === undefined) return p.allowSameOutput ? { kind: 'allowed', reason: p.allowSameOutput } : { kind: 'placeholder', rule: 'no_variant' }
  if (isDeepStrictEqual(p.outA, p.outB) && !isDeepStrictEqual(p.inputA, p.inputB)) {
    return p.allowSameOutput ? { kind: 'allowed', reason: p.allowSameOutput } : { kind: 'placeholder', rule: 'same_output' }
  }
  return { kind: 'ok' }
}

import { type Unmeasured, UNMEASURED } from './schema.js'

export interface Ratio {
  num: number
  den: number
  /** 'undefined' when the denominator is zero. Never 0 and never 100%. */
  value: number | 'undefined'
}
export const ratio = (num: number, den: number): Ratio => ({ num, den, value: den === 0 ? 'undefined' : num / den })
export const fmtRatio = (r: Ratio): string => (r.value === 'undefined' ? 'undefined' : `${(r.value * 100).toFixed(1)}% (${r.num}/${r.den})`)
export const fmtMeasured = (m: number | Unmeasured | undefined): string => (typeof m === 'number' ? String(m) : 'unmeasured')
/** Returns the value, or `unmeasured` when it was not taken. A missing value is never turned into a number. */
export const measured = (v: number | null | undefined): number | Unmeasured => (typeof v === 'number' && Number.isFinite(v) ? v : UNMEASURED)

export interface ScenarioScores {
  /** null = not applicable */
  selection: boolean | null
  parameters: { satisfied: number; expected: number }
  taskSuccess: boolean
  finalState: boolean | null
  unconfirmedSensitive: number
}

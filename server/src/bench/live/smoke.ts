import type { Scenario } from '../../eval/schema.js'

/** A cheap first live run: 10 scenarios, at least one of each of the 7 case types, direct and complex. */
export const SMOKE_IDS: readonly string[] = [
  'E-direct-001',
  'E-direct-051',
  'E-indirect-001',
  'E-multi-001',
  'E-multi-005',
  'E-follow-001',
  'E-follow-014',
  'E-ambig-001',
  'E-unsup-001',
  'E-fail-001',
]

export const selectSmoke = (all: Scenario[]): Scenario[] => all.filter((s) => SMOKE_IDS.includes(s.id))

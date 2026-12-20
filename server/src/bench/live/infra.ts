import type { BenchStatus, InfraKind } from '../types.js'

/**
 * A scenario is an infra failure when it did not pass and the planner never got a usable model response because of the
 * provider: a quota, a rate limit, a timeout while the model was working, or an outage. A scenario that failed on
 * model output (wrong plan, invalid output) is a task failure.
 */
export function classifyInfra(x: { status: BenchStatus; failedCodes: string[]; quotaStopped: boolean; timedOut: boolean; inFlightAtTimeout: boolean }): InfraKind | null {
  if (x.status === 'pass') return null
  if (x.quotaStopped) return 'quota'
  if (x.failedCodes.includes('rate_limited')) return 'rate_limited'
  if (x.failedCodes.includes('timeout') || (x.timedOut && x.inFlightAtTimeout)) return 'timeout'
  if (x.failedCodes.some((c) => c === 'provider_error' || c === 'not_configured')) return 'provider_down'
  return null
}

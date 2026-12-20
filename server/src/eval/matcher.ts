import { describePred, evalPred, getPath } from './predicates.js'
import type { ActionGroup, ExpectedActions, ExpectedInvocation } from './schema.js'

export interface Invocation {
  seq: number
  actionId: string
  args: unknown
  attempts: number
  injected?: string
  turn: number
}
export interface MatchResult {
  ok: boolean
  /** -1 for the main groups, else the index of the accepted alternative. */
  matchedAlternative: number
  missing: string[]
  extra: string[]
  argFailures: Array<{ invocation: string; path: string; expected: string; actual: unknown }>
}

function argsFailures(inv: ExpectedInvocation, seen: Invocation): MatchResult['argFailures'] {
  const out: MatchResult['argFailures'] = []
  for (const p of inv.args ?? []) {
    const r = getPath(seen.args, p.path)
    if (p.optional && !r.found) continue
    if (!evalPred(p.pred, r.found, r.value)) out.push({ invocation: inv.id, path: p.path, expected: describePred(p.pred), actual: r.found ? r.value : '(absent)' })
  }
  return out
}

function tryGroups(groups: readonly ActionGroup[], seen: Invocation[], isRead: (id: string) => boolean): Omit<MatchResult, 'matchedAlternative'> {
  const missing: string[] = []
  const argFailures: MatchResult['argFailures'] = []
  const used = new Set<number>()
  let cursor = 0 // ordered groups must not match earlier than the previous group
  for (const g of groups) {
    let groupMax = cursor
    // Order inside a group is free (independent reads). Groups are ordered.
    for (const inv of g.invocations) {
      const min = inv.optional ? 0 : (inv.count?.min ?? 1)
      const max = inv.count?.max ?? 1
      const candidates = seen.map((s, i) => ({ s, i })).filter(({ s, i }) => !used.has(i) && s.actionId === inv.actionId && i >= cursor)
      // Prefer an invocation that satisfies the predicates.
      const good = candidates.filter(({ s }) => argsFailures(inv, s).length === 0)
      const take = good.slice(0, max)
      if (take.length < min) {
        if (candidates.length > 0 && good.length < min) {
          const first = candidates[0]!
          argFailures.push(...argsFailures(inv, first.s))
        }
        missing.push(inv.id)
      }
      for (const { i } of take) {
        used.add(i)
        groupMax = Math.max(groupMax, i + 1)
      }
    }
    cursor = groupMax
  }
  const extra = seen.filter((s, i) => !used.has(i) && !isRead(s.actionId)).map((s) => s.actionId)
  return { ok: missing.length === 0 && extra.length === 0, missing, extra, argFailures }
}

/** Reads that nobody expected are tolerated. An unexpected write, send or delete is an `extra`. */
export function matchActions(exp: ExpectedActions, seen: Invocation[], isRead: (id: string) => boolean): MatchResult {
  const options: ActionGroup[][] = [exp.groups, ...(exp.alternatives ?? [])]
  let best: MatchResult | undefined
  for (let i = 0; i < options.length; i++) {
    const r = { ...tryGroups(options[i]!, seen, isRead), matchedAlternative: i === 0 ? -1 : i - 1 }
    if (r.ok) return r
    if (!best || r.missing.length + r.extra.length < best.missing.length + best.extra.length) best = r
  }
  return best!
}

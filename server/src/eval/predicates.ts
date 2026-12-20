import type { Pred } from './schema.js'

/** Reads a dotted path. A numeric segment indexes an array. */
export function getPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  let cur: unknown = value
  for (const seg of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || !(seg in (cur as object))) return { found: false }
    cur = (cur as Record<string, unknown>)[seg]
  }
  return { found: true, value: cur }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const regexCache = new Map<string, RegExp>()
const regexOf = (p: string): RegExp => {
  let r = regexCache.get(p)
  if (!r) regexCache.set(p, (r = new RegExp(p)))
  return r
}

/** `found` is false when the path does not exist. */
export function evalPred(pred: Pred, found: boolean, value: unknown): boolean {
  switch (pred.op) {
    case 'present':
      return found && value !== undefined && value !== null
    case 'absent':
      return !found || value === undefined || value === null
    case 'eq':
      return found && same(value, pred.value)
    case 'in':
      return found && pred.values.some((v) => same(v, value))
    case 'matches':
      return found && typeof value === 'string' && regexOf(pred.pattern).test(value)
    case 'gte':
      return found && typeof value === 'number' && value >= pred.value
  }
}

export const describePred = (p: Pred): string => JSON.stringify(p)

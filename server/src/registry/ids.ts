import type { Effect } from './types.js'

export const MODULE_ID_RE = /^M\d{2}$/
export const ACTION_ID_RE = /^M\d{2}\.A\d{2}$/
export const EFFECTS: readonly Effect[] = ['read', 'write', 'destructive', 'external']

/** 'M01.A02' -> 'M01' */
export function moduleOfAction(actionId: string): string {
  return actionId.split('.')[0] ?? ''
}

export function isMutating(effects: readonly Effect[]): boolean {
  return effects.some((e) => e !== 'read')
}

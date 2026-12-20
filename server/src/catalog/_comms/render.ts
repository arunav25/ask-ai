import type { VarSpec } from '../../domain/comms.js'
import { fail } from '../_shared/core.js'

const VAR_RE = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\}\}/g
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])
export const VAR_NAME_RE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/

export type Scalar = string | number | boolean
export interface RenderResult {
  text: string
  used: string[]
  /** Variables that had no value. They stay in the text as written, so a gap is never silent. */
  missing: string[]
}

/** Unique variable names in order of first use. */
export function extractVars(...texts: Array<string | null | undefined>): string[] {
  const seen = new Set<string>()
  for (const t of texts) for (const m of (t ?? '').matchAll(VAR_RE)) seen.add(m[1] as string)
  return [...seen]
}

/** Dotted keys become nested objects. Unsafe path segments are rejected. */
export function nest(flat: Record<string, Scalar>): Record<string, unknown> {
  const root: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.')
    if (!VAR_NAME_RE.test(key) || parts.some((p) => FORBIDDEN.has(p))) fail('validation_failed', `Invalid variable name "${key}".`, { fieldErrors: [{ key, code: 'variable_name' }] })
    let node = root
    parts.slice(0, -1).forEach((p) => {
      const next = node[p]
      node[p] = typeof next === 'object' && next !== null ? next : Object.create(null)
      node = node[p] as Record<string, unknown>
    })
    node[parts[parts.length - 1] as string] = value
  }
  return root
}

function lookup(data: Record<string, unknown>, path: string): string | undefined {
  let node: unknown = data
  for (const part of path.split('.')) {
    if (FORBIDDEN.has(part) || typeof node !== 'object' || node === null || !Object.prototype.hasOwnProperty.call(node, part)) return undefined
    node = (node as Record<string, unknown>)[part]
  }
  return typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean' ? String(node) : undefined
}

/** Replaces {{a.b}} with data values. Optional variables without a value render as empty text. */
export function render(text: string, data: Record<string, unknown>, optional: ReadonlySet<string> = new Set()): RenderResult {
  const used = extractVars(text)
  const missing = new Set<string>()
  const out = text.replace(VAR_RE, (whole, name: string) => {
    const v = lookup(data, name)
    if (v !== undefined) return v
    if (optional.has(name)) return ''
    missing.add(name)
    return whole
  })
  return { text: out, used, missing: [...missing] }
}

export const optionalNames = (vars: readonly VarSpec[]): Set<string> => new Set(vars.filter((v) => !v.required).map((v) => v.name))

/** Like render, but an unresolved variable is a validation error that names it. */
export function renderStrict(text: string, data: Record<string, unknown>, optional: ReadonlySet<string> = new Set()): string {
  const r = render(text, data, optional)
  if (r.missing.length > 0) {
    fail('validation_failed', `Missing template variables: ${r.missing.join(', ')}.`, { missing: r.missing, fieldErrors: r.missing.map((key) => ({ key, code: 'missing_variable' })) })
  }
  return r.text
}

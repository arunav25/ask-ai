import { z } from 'zod'
import type { VarSpec } from '../../domain/comms.js'
import { extractVars, VAR_NAME_RE } from './render.js'
import { fail } from '../_shared/core.js'

export const varSpec = z.object({ name: z.string().min(1).max(80), required: z.boolean().default(true), sample: z.string().max(500).nullable().default(null) }).strict()
const stored = z.array(z.object({ name: z.string(), required: z.boolean(), sample: z.string().nullable() }))

export function parseVars(json: string): VarSpec[] {
  const parsed = stored.safeParse(JSON.parse(json))
  return parsed.success ? parsed.data : []
}

/** Checks names and uniqueness of declared variables. */
export function checkDeclared(vars: readonly VarSpec[]): void {
  const seen = new Set<string>()
  vars.forEach((v, n) => {
    if (!VAR_NAME_RE.test(v.name) || /(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(v.name)) fail('validation_failed', `Invalid variable name "${v.name}".`, { fieldErrors: [{ key: `variables.${n}.name`, code: 'variable_name' }] })
    if (seen.has(v.name)) fail('validation_failed', `Variable "${v.name}" is declared twice.`, { fieldErrors: [{ key: `variables.${n}.name`, code: 'duplicate' }] })
    seen.add(v.name)
  })
}

/** Declared variables plus any used in the text but not declared (inferred as required). */
export function withInferred(declared: readonly VarSpec[], ...texts: Array<string | null | undefined>): VarSpec[] {
  const names = new Set(declared.map((v) => v.name))
  return [...declared, ...extractVars(...texts).filter((n) => !names.has(n)).map((name) => ({ name, required: true, sample: null }))]
}

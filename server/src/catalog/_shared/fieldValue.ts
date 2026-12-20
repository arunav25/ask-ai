import type { CustomFieldDef, CustomFieldType } from '../../domain/types.js'
import { fail } from './errors.js'
import { readJson } from './json.js'
import { z } from 'zod'

export interface FieldOption {
  value: string
  label: string
  retired: boolean
}
export interface FieldRules {
  minLength?: number
  maxLength?: number
  pattern?: string
  min?: number | string
  max?: number | string
  integer?: boolean
}

const optionSchema = z.array(z.object({ value: z.string(), label: z.string(), retired: z.boolean().default(false) }))
const rulesSchema = z.record(z.string(), z.unknown())

export const readOptions = (def: Pick<CustomFieldDef, 'optionsJson'>): FieldOption[] => readJson(optionSchema, def.optionsJson, [])
export const readRules = (def: Pick<CustomFieldDef, 'validationJson'>): FieldRules => readJson(rulesSchema, def.validationJson, {}) as FieldRules

export type FieldValue = string | number | boolean

/** Which rule keys each field type accepts. */
export const RULE_KEYS: Record<CustomFieldType, readonly string[]> = {
  text: ['minLength', 'maxLength', 'pattern'],
  number: ['min', 'max', 'integer'],
  date: ['min', 'max'],
  boolean: [],
  dropdown: [],
}

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Returns the canonical stored text, or throws invalid_input. `retired` options are refused for new values. */
export function validateFieldValue(def: Pick<CustomFieldDef, 'type' | 'validationJson' | 'optionsJson' | 'key'>, value: unknown): string {
  const rules = readRules(def)
  const bad = (why: string): never => fail('invalid_input', `Value for ${def.key} ${why}`)
  switch (def.type) {
    case 'text': {
      if (typeof value !== 'string') return bad('must be text')
      if (value.length > 2000) return bad('is too long')
      if (typeof rules.minLength === 'number' && value.length < rules.minLength) return bad(`must have at least ${rules.minLength} characters`)
      if (typeof rules.maxLength === 'number' && value.length > rules.maxLength) return bad(`must have at most ${rules.maxLength} characters`)
      if (typeof rules.pattern === 'string' && !new RegExp(rules.pattern).test(value)) return bad('does not match the required pattern')
      return value
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return bad('must be a number')
      if (rules.integer === true && !Number.isInteger(value)) return bad('must be a whole number')
      if (typeof rules.min === 'number' && value < rules.min) return bad(`must be at least ${rules.min}`)
      if (typeof rules.max === 'number' && value > rules.max) return bad(`must be at most ${rules.max}`)
      return String(value)
    }
    case 'date': {
      if (typeof value !== 'string' || !isDate(value)) return bad('must be a calendar date (YYYY-MM-DD)')
      if (typeof rules.min === 'string' && value < rules.min) return bad(`must be on or after ${rules.min}`)
      if (typeof rules.max === 'string' && value > rules.max) return bad(`must be on or before ${rules.max}`)
      return value
    }
    case 'boolean':
      if (typeof value !== 'boolean') return bad('must be true or false')
      return value ? 'true' : 'false'
    case 'dropdown': {
      if (typeof value !== 'string') return bad('must be an option value')
      const opt = readOptions(def).find((o) => o.value === value)
      if (!opt) return bad('is not an option of this field')
      if (opt.retired) return bad('uses a retired option')
      return value
    }
  }
}

/** Reads stored text back as its typed value. */
export function typedValue(type: CustomFieldType, text: string): FieldValue {
  if (type === 'number') return Number(text)
  if (type === 'boolean') return text === 'true'
  return text
}

import { z } from 'zod'
import { CURRENCIES, MAX_CENTS } from './money.js'

export const Id = z.string().min(1).max(64)
export const Cents = z.number().int().min(0).max(MAX_CENTS)
export const PosCents = z.number().int().min(1).max(MAX_CENTS)
export const Qty = z.number().int().min(1).max(10_000)
export const Currency = z.enum(CURRENCIES)
export const ExpectedVersion = z.number().int().min(1).optional()
export const IsoDate = z.iso.date()
export const IsoInstant = z.iso.datetime()
/** Upper-case region code such as US, US-CA, DE or '*' for any region. */
export const Region = z.string().regex(/^([A-Z]{2}(-[A-Z0-9]{1,3})?|\*)$/, 'Use a code such as US-CA, DE or *')
export const Text = z.string().min(1).max(2000)
export const Name = z.string().min(1).max(120)
export const Category = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lower case letters, digits and _')
export const Sku = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, 'Use letters, digits . _ -')

/** The summary every mutating action returns. */
export const Ref = z.object({ id: z.string(), version: z.number().int() })

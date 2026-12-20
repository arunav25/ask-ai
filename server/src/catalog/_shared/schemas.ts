import { z } from 'zod'

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be an id')
export const expectedVersion = z.number().int().min(1).optional()
export const shortText = z.string().trim().min(1).max(200)
export const reasonText = z.string().trim().min(1).max(500)
export const longText = z.string().max(10_000)
export const emailSchema = z.string().trim().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address')
export const phoneSchema = z.string().trim().regex(/^\+?[0-9][0-9 ()-]{5,24}$/, 'must be a phone number')
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
  }, 'must be a real calendar date')
export const moneyCents = z.number().int().min(0).max(1_000_000_000_000)
export const currency = z.string().regex(/^[A-Z]{3}$/, 'must be a 3-letter currency code')
export const nullableId = idSchema.nullable()

export const pageInput = {
  limit: z.number().int().min(1).max(100).default(25),
  offset: z.number().int().min(0).default(0),
}

export const pageOutput = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    nextOffset: z.number().int().nullable(),
  })

/** Output for write actions that only confirm a state change. */
export const versioned = { id: z.string(), version: z.number().int() }

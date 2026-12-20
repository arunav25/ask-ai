import { z } from 'zod'

export const PageIn = {
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).default(0),
}
export const pageOut = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int() })

export function paginate<T>(rows: readonly T[], p: { limit: number; offset: number }): { items: T[]; total: number } {
  return { items: rows.slice(p.offset, p.offset + p.limit), total: rows.length }
}

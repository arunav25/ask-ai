import type { z } from 'zod'

/** Parses stored JSON text. Falls back to `fallback` when it is malformed or has the wrong shape. */
export function readJson<S extends z.ZodType>(schema: S, text: string, fallback: z.output<S>): z.output<S> {
  try {
    const r = schema.safeParse(JSON.parse(text))
    return r.success ? r.data : fallback
  } catch {
    return fallback
  }
}
export const writeJson = (v: unknown): string => JSON.stringify(v)

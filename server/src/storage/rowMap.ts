const toCamel = (s: string): string => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())

/** snake_case row to camelCase object. Boolean columns are not converted here. */
export function toRowCamel<T>(raw: Record<string, unknown>): T {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) out[toCamel(k)] = v
  return out as T
}

import type { ActionDescription } from '../registry/registry.js'
import type { JsonSchema } from '../registry/validate.js'

function typeOf(s: JsonSchema | undefined): string {
  if (!s) return 'any'
  const any = (s.anyOf ?? s.oneOf) as JsonSchema[] | undefined
  if (any) return any.map(typeOf).join('|')
  if (Array.isArray(s.enum)) return (s.enum as unknown[]).map((v) => JSON.stringify(v)).join('|')
  if (s.type === 'array') return `${typeOf(s.items as JsonSchema)}[]`
  if (s.type === 'object') return '{...}'
  const fmt = typeof s.format === 'string' ? `(${s.format})` : ''
  return `${String(s.type ?? 'any')}${fmt}`
}

function signature(schema: JsonSchema, depth: number): string {
  const props = (schema.properties ?? {}) as Record<string, JsonSchema>
  const req = new Set((schema.required ?? []) as string[])
  const parts = Object.entries(props).map(([k, v]) => {
    const t = depth > 0 && v.type === 'array' && (v.items as JsonSchema | undefined)?.type === 'object' ? `${signature(v.items as JsonSchema, depth - 1)}[]` : typeOf(v)
    const def = v.default !== undefined ? `=${JSON.stringify(v.default)}` : ''
    return `${k}${req.has(k) ? '' : '?'}:${t}${def}`
  })
  return `{${parts.join(', ')}}`
}

/** One compact block per action: name, effect, description, args and returns. */
export function renderAction(d: ActionDescription): string {
  return `${d.id} ${d.name} [${d.effects.join(',')}] - ${d.description}\n  args: ${signature(d.inputSchema, 0)}\n  returns: ${signature(d.outputSchema, 1)}`
}

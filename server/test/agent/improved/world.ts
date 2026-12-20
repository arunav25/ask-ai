import { z } from 'zod'
import { type Action, createRegistry, defineModule } from '../../../src/registry/index.js'
import type { MockFixture } from '../../../src/llm/mockScript.js'
import type { LlmRequest } from '../../../src/llm/types.js'

/** A small, fully controlled catalog: widgets (M05) and gadgets (M06). Handlers count calls and can be gated. */
export interface World {
  registry: ReturnType<typeof createRegistry>
  widgets: Array<{ id: string; name: string }>
  gadgets: Array<{ id: string; name: string }>
  calls: Record<string, number>
  /** Reads in flight now and the most seen. */
  flight: { now: number; max: number }
  /** When set, every read waits on it. Lets a test hold reads open and count them. */
  gate?: { wait: () => Promise<void> }
  /** Order in which writes started and ended. */
  writeLog: string[]
}

const list = z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })), total: z.number() })
const rec = z.object({ id: z.string(), name: z.string() })

export function createWorld(): World {
  const w: World = {
    registry: undefined as never,
    widgets: [{ id: 'w1', name: 'Alpha' }],
    gadgets: [{ id: 'g1', name: 'Gizmo' }],
    calls: {},
    flight: { now: 0, max: 0 },
    writeLog: [],
  }
  const count = (id: string) => (w.calls[id] = (w.calls[id] ?? 0) + 1)
  const read = (id: string, pick: () => Array<{ id: string; name: string }>) => async () => {
    count(id)
    w.flight.now++
    w.flight.max = Math.max(w.flight.max, w.flight.now)
    try {
      await w.gate?.wait()
      const items = pick().map((x) => ({ ...x }))
      return { items, total: items.length }
    } finally {
      w.flight.now--
    }
  }
  const write = (id: string, run: (i: { name: string }) => { id: string; name: string }) => async (i: { name: string }) => {
    count(id)
    w.writeLog.push(`start:${i.name}`)
    await new Promise((r) => setTimeout(r, 1))
    const out = run(i)
    w.writeLog.push(`end:${i.name}`)
    return out
  }
  const a = (id: string, moduleId: string, name: string, description: string, effects: string[], input: z.ZodTypeAny, output: z.ZodTypeAny, execute: unknown) =>
    ({ id, moduleId, name, description, effects, input, output, execute }) as unknown as Action
  w.registry = createRegistry([
    defineModule({
      id: 'M05',
      name: 'Widgets',
      description: 'Widgets',
      actions: [
        a('M05.A01', 'M05', 'Search widgets', 'Finds widgets by name text. Use when: looking for a widget.', ['read'], z.object({ q: z.string().optional() }), list, read('M05.A01', () => w.widgets)),
        a('M05.A02', 'M05', 'Create widget', 'Creates a widget with a name. Use when: adding a widget.', ['write'], z.object({ name: z.string() }), rec, write('M05.A02', (i) => {
          const r = { id: `w${w.widgets.length + 1}`, name: i.name }
          w.widgets.push(r)
          return r
        })),
      ],
    }),
    defineModule({
      id: 'M06',
      name: 'Gadgets',
      description: 'Gadgets',
      actions: [
        a('M06.A01', 'M06', 'Search gadgets', 'Finds gadgets by name text. Use when: looking for a gadget.', ['read'], z.object({ q: z.string().optional() }), list, read('M06.A01', () => w.gadgets)),
        a('M06.A02', 'M06', 'Create gadget', 'Creates a gadget with a name. Use when: adding a gadget.', ['write'], z.object({ name: z.string() }), rec, write('M06.A02', (i) => {
          const r = { id: `g${w.gadgets.length + 1}`, name: i.name }
          w.gadgets.push(r)
          return r
        })),
      ],
    }),
  ])
  return w
}

export const step = (id: string, actionId: string, args: Record<string, unknown> = {}, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
export const planOf = (...steps: Array<ReturnType<typeof step>>) => ({ kind: 'plan', steps })

/** A planner fixture without a fixed usage, so the mock counts the real prompt size. */
export const plannerFixture = (output: Record<string, unknown> | ((req: LlmRequest) => unknown), opts: { repeat?: boolean } = {}): MockFixture => ({
  when: (req) => req.purpose === 'plan',
  output: (req) => ({ kind: 'json', value: typeof output === 'function' ? (output as (r: LlmRequest) => unknown)(req) : output }),
  repeat: opts.repeat,
})

/** Action ids and the section they appear in. Read from the planner prompt. */
export function promptActions(req: LlmRequest): { full: string[]; stub: string[] } {
  const text = typeof req.system === 'string' ? req.system : req.system.map((b) => b.text).join('\n')
  const section = (tag: string) => (text.match(new RegExp(`\\n<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1] ?? '').split('\n').flatMap((l) => (l.match(/^(M\d{2}\.A\d{2}) /) ? [l.slice(0, 7)] : []))
  return { full: section('actions'), stub: section('stubs') }
}

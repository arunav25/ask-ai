// Developer aid: npx tsx server/test/smoke/debug.ts M39.A02 -> shows the first generated input and its failure.
import { loadRegistry } from '../../src/registry/index.js'
import { attempts, generateInput } from './generate.js'
import { OVERRIDES } from './overrides.js'
import { freshScope, makeTemplate } from './harness.js'
const reg = await loadRegistry()
const t = makeTemplate()
for (const id of process.argv.slice(2)) {
  const e = reg.get(id)!
  const hint = reg.modules().find((m) => m.id === e.summary.moduleId)?.name ?? ''
  console.log(id, e.summary.name, JSON.stringify(e.description.inputSchema.properties ? Object.keys(e.description.inputSchema.properties) : []))
  const ov = OVERRIDES[id]
  const cands = [...(ov?.inputs ?? []), ...(ov?.inputs?.length ? [] : [attempts()[0]!, attempts()[12]!].map((a) => generateInput(e.description.inputSchema, { ...a, hint }, t.pools)))]
  for (const input of cands) {
    const s = freshScope(reg, t)
    await ov?.build?.(s)
    const r = await s.run(id, input, { grant: true })
    console.log('  ', JSON.stringify(input).slice(0, 300), r.ok ? 'OK' : JSON.stringify({ ...r.error, actionId: undefined }).slice(0, 330))
    s.close()
  }
}
t.dispose()

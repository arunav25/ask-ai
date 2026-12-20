import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createRegistry, defineAction, defineModule } from '../../src/registry/index.js'
import { type Template, makeTemplate } from './harness.js'
import { evaluate, runSmoke } from './runner.js'

const input = z.object({ name: z.string().min(1).max(50) }).strict()
const make = (id: string, effects: Array<'read' | 'write'>, execute: (i: { name: string }) => Promise<unknown>) =>
  defineAction({ id, moduleId: 'M99', name: id, description: 'fixture', input, output: z.object({ echo: z.string().optional(), ok: z.boolean().optional() }), effects, execute: execute as never })

const registry = createRegistry([
  defineModule({
    id: 'M99',
    name: 'Fixtures',
    description: 'negative-run fixtures',
    actions: [
      make('M99.A01', ['read'], async () => {
        throw new Error('boom')
      }),
      make('M99.A02', ['read'], async () => ({ ok: true })), // constant output
      make('M99.A03', ['write'], async (i) => ({ echo: i.name })), // writes nothing
      make('M99.A04', ['read'], async (i) => ({ echo: i.name })), // genuine
    ],
  }),
])

let template: Template
beforeAll(() => {
  template = makeTemplate()
})
afterAll(() => template.dispose())

describe('smoke runner negative run', () => {
  it('names each failing ID, flags placeholders and exits 1', async () => {
    const out = await runSmoke({ registry, template, expected: 4 })
    const by = Object.fromEntries(out.results.map((r) => [r.id, r]))
    expect(by['M99.A01']).toMatchObject({ status: 'fail' })
    expect(by['M99.A02']).toMatchObject({ status: 'fail', failedRule: 'placeholder:same_output' })
    expect(by['M99.A03']).toMatchObject({ status: 'fail', failedRule: 'placeholder:no_state_change' })
    expect(by['M99.A04']).toMatchObject({ status: 'pass' })
    expect(out.exitCode).toBe(1)
    expect(out.failures.join('\n')).toMatch(/M99\.A01 failed[\s\S]*M99\.A02 failed[\s\S]*M99\.A03 failed/)
    expect(out.failures.join('\n')).not.toContain('M99.A04')
  })
  it('fails when fewer results exist than the catalog expects', () => {
    expect(evaluate([], { expected: 500 })).toMatchObject({ exitCode: 1, failures: ['expected 500 results, got 0'] })
    expect(evaluate([], { expected: 500, only: 'M01' }).exitCode).toBe(0)
  })
})

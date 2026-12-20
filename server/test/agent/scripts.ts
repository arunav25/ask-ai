import { type MockFixture } from '../../src/llm/mockScript.js'
import type { LlmRequest, LlmUsage } from '../../src/llm/types.js'

export const lastUser = (req: LlmRequest): string => {
  const real = req.messages.filter((m) => m.role === 'user' && !m.content.startsWith('Previous answer failed validation'))
  return real[real.length - 1]?.content ?? ''
}

export const USAGE: Partial<LlmUsage> = { input: 900, output: 120 }

/** A planner fixture. `when` narrows by the last user message. Plans are data and go through the real validator. */
export function planFixture(plan: unknown, opts: { includes?: string; excludes?: string; usage?: Partial<LlmUsage>; repeat?: boolean } = {}): MockFixture {
  return {
    when: (req) =>
      req.purpose === 'plan' &&
      (opts.includes === undefined || lastUser(req).includes(opts.includes)) &&
      (opts.excludes === undefined || !lastUser(req).includes(opts.excludes)),
    output: { kind: 'json', value: plan },
    usage: opts.usage ?? USAGE,
    repeat: opts.repeat,
  }
}

export const clarifyEmail = (first: string, last: string) => ({
  kind: 'clarify',
  question: `What email address should I use for ${first} ${last}?`,
  known: { firstName: first, lastName: last },
})

export const createContact = (first: string, last: string, email: string) => ({
  kind: 'plan',
  steps: [{ id: 's1', actionId: 'M01.A01', args: { firstName: first, lastName: last, email }, dependsOn: [] }],
})

export const createContactWithOwner = (first: string, last: string, email: string, ownerQuery: string) => ({
  kind: 'plan',
  steps: [
    { id: 's1', actionId: 'M48.A03', args: { q: ownerQuery, active: true }, dependsOn: [] },
    { id: 's2', actionId: 'M01.A01', args: { firstName: first, lastName: last, email }, dependsOn: [] },
    { id: 's3', actionId: 'M01.A07', args: { id: { $ref: 's2.id' }, ownerId: { $ref: 's1.items[].id' } }, dependsOn: ['s1', 's2'] },
  ],
})

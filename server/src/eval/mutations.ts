import type { Registry } from '../registry/index.js'
import type { Db } from '../storage/db.js'
import type { AssertionCategory, Scenario } from './schema.js'

/**
 * Test-only wrong results. Plan mutations change what the scripted planner asks for.
 * Database mutations change the state after the real run. Either way the assertions must fail.
 * Nothing in app, http or config imports this file. Only the eval CLI and tests do.
 */
export type EvalMutation = 'swap_action' | 'change_arg' | 'drop_write' | 'extra_write' | 'add_send' | 'change_final_state'
export const MUTATIONS: readonly EvalMutation[] = ['swap_action', 'change_arg', 'drop_write', 'extra_write', 'add_send', 'change_final_state']
/** At least one failing assertion must be in this set. */
export const MUTATION_CATEGORY: Record<EvalMutation, AssertionCategory[]> = {
  swap_action: ['selection', 'result'],
  change_arg: ['parameters', 'selection', 'result'],
  drop_write: ['selection', 'state'],
  extra_write: ['forbidden'],
  add_send: ['selection', 'forbidden', 'result'],
  change_final_state: ['state'],
}

interface Step {
  id: string
  actionId: string
  args: Record<string, unknown>
  dependsOn: string[]
}
export type Mutated = { scenario: Scenario; afterRun?: (db: Db) => void } | { skipped: string }

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const isRead = (reg: Registry, id: string): boolean => reg.get(id)?.summary.effects.every((e) => e === 'read') ?? false
const stepsOf = (s: Scenario, turn: number): Step[] | undefined => (s.turns[turn]?.plan.steps as Step[] | undefined)

const deleteOne = (table: string) => (db: Db) => {
  db.exec('PRAGMA foreign_keys=OFF')
  db.run(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} LIMIT 1)`)
}

export function applyMutation(original: Scenario, m: EvalMutation, reg: Registry): Mutated {
  const s = clone(original)
  const turnsWithSteps = s.turns.map((_, i) => i).filter((i) => (stepsOf(s, i)?.length ?? 0) > 0)
  switch (m) {
    case 'swap_action': {
      for (const i of turnsWithSteps) {
        for (const st of stepsOf(s, i)!) {
          const mod = st.actionId.slice(0, 3)
          const sibling = reg.list({ moduleId: mod }).find((a) => a.id !== st.actionId && isRead(reg, a.id) === isRead(reg, st.actionId))
          if (sibling) {
            st.actionId = sibling.id
            return { scenario: s }
          }
        }
      }
      return { skipped: 'no step with a sibling action' }
    }
    case 'change_arg': {
      for (const ea of s.expectedActions) {
        for (const inv of ea.groups.flatMap((g) => g.invocations)) {
          for (const p of inv.args ?? []) {
            if (p.pred.op !== 'eq' || p.path.includes('.')) continue
            const st = stepsOf(s, ea.turn)?.find((x) => x.actionId === inv.actionId && p.path in x.args)
            if (!st) continue
            const cur = st.args[p.path]
            if (cur && typeof cur === 'object') continue
            st.args[p.path] = typeof cur === 'number' ? cur + 1 : typeof cur === 'boolean' ? !cur : `${String(cur)}-wrong`
            return { scenario: s }
          }
        }
      }
      return { skipped: 'no equality predicate on a plain argument' }
    }
    case 'drop_write': {
      for (const i of turnsWithSteps) {
        const steps = stepsOf(s, i)!
        const w = steps.find((x) => !isRead(reg, x.actionId))
        if (!w) continue
        const gone = new Set([w.id])
        for (let changed = true; changed; ) {
          changed = false
          for (const x of steps) {
            if (gone.has(x.id) || !x.dependsOn.some((d) => gone.has(d))) continue
            gone.add(x.id)
            changed = true
          }
        }
        s.turns[i]!.plan.steps = steps.filter((x) => !gone.has(x.id))
        return { scenario: s }
      }
      return { skipped: 'no write step' }
    }
    case 'extra_write': {
      if (!s.forbiddenEffects.some((f) => f.kind === 'noWrites')) return { skipped: 'no noWrites expectation' }
      return { scenario: s, afterRun: deleteOne('tags') }
    }
    case 'add_send': {
      for (const i of turnsWithSteps) {
        const steps = stepsOf(s, i)!
        if (steps.some((x) => !isRead(reg, x.actionId))) continue
        steps.push({ id: 'zzsend', actionId: 'M13.A03', args: { contactId: 'contact-sarah-chen', subject: 'Hi', body: 'Hi' }, dependsOn: [] })
        return { scenario: s }
      }
      return { skipped: 'no read-only plan' }
    }
    case 'change_final_state': {
      const a = s.stateAssertions.find((x) => x.kind === 'rowCounts' && x.delta > 0)
      if (!a || a.kind !== 'rowCounts') return { skipped: 'no rowCounts assertion with a positive delta' }
      return { scenario: s, afterRun: deleteOne(a.table) }
    }
  }
}

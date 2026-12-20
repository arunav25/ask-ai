import { isAbsolute, relative, resolve } from 'node:path'
import { MUTATIONS, type EvalMutation } from './mutations.js'

export class UsageError extends Error {}

export interface EvalArgs {
  provider: string
  split: 'dev' | 'heldout' | 'all'
  ids?: string[]
  caseType?: string
  out?: string
  timeoutMs?: number
  seedWrong?: EvalMutation[]
}

/** Output may only go under eval-out/ or docs/evidence/eval/ of the repository. */
export function confineOut(out: string, repoRoot: string): string {
  const abs = resolve(repoRoot, out)
  const ok = ['eval-out', 'docs/evidence/eval'].some((root) => {
    const rel = relative(resolve(repoRoot, root), abs)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
  if (!ok) throw new UsageError(`--out must be inside eval-out/ or docs/evidence/eval/ (got ${out})`)
  return abs
}

export function parseArgs(argv: string[]): EvalArgs {
  const a: EvalArgs = { provider: 'mock', split: 'all' }
  const val = (i: number, flag: string): string => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value`)
    return v
  }
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i]!
    if (f === '--') continue
    else if (f === '--provider') a.provider = val(i++, f)
    else if (f === '--split') {
      const v = val(i++, f)
      if (v !== 'dev' && v !== 'heldout' && v !== 'all') throw new UsageError('--split must be dev, heldout or all')
      a.split = v
    } else if (f === '--ids') a.ids = val(i++, f).split(',')
    else if (f === '--case-type') a.caseType = val(i++, f)
    else if (f === '--out') a.out = val(i++, f)
    else if (f === '--timeout-ms') {
      a.timeoutMs = Number(val(i++, f))
      if (!Number.isInteger(a.timeoutMs) || a.timeoutMs < 1) throw new UsageError('--timeout-ms must be a positive integer')
    } else if (f === '--seed-wrong') {
      const next = argv[i + 1]
      if (next && !next.startsWith('--')) {
        i++
        if (next !== 'all' && !MUTATIONS.includes(next as EvalMutation)) throw new UsageError(`--seed-wrong must be all or one of ${MUTATIONS.join(', ')}`)
        a.seedWrong = next === 'all' ? [...MUTATIONS] : [next as EvalMutation]
      } else a.seedWrong = [...MUTATIONS]
    } else throw new UsageError(`unknown flag ${f}`)
  }
  return a
}

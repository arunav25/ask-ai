import { isAbsolute, join, relative, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import { UsageError } from '../../eval/args.js'
import { type LiveProviderName, liveGate } from '../gate.js'

export type LiveKind = 'bench' | 'eval'

export interface LiveArgs {
  provider: LiveProviderName
  budgetUsd: number
  label: string
  resume: boolean
  concurrency: number
  /** undefined = unlimited. */
  maxRpm?: number
  subset?: 'smoke'
  split: 'all' | 'dev' | 'heldout'
  ids?: string[]
  caseType?: string
  reps: number
  timeoutMs: number
}

export const LIVE_TIMEOUT_MS = 180_000
const LABEL = /^[a-z0-9][a-z0-9._-]{0,63}$/

/** A label is one folder name. No separators, no "..", no absolute path. */
export function checkLabel(label: string, flag = '--label'): string {
  if (!LABEL.test(label) || label.includes('..')) throw new UsageError(`${flag} must be 1 to 64 characters of a-z, 0-9, ".", "_" or "-", start with a letter or digit, and contain no ".." or path separator (got "${label}")`)
  return label
}

export const defaultLabel = (provider: string, now: Date): string => `${provider}-${now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').toLowerCase()}`

export function parseLiveArgs(argv: string[], kind: LiveKind, now: Date = new Date()): LiveArgs {
  const gate = liveGate(argv, { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' })
  if (!gate.ok || gate.provider === 'mock') throw new UsageError(gate.ok ? 'not a live run' : gate.message)
  const a: LiveArgs = { provider: gate.provider, budgetUsd: gate.budgetUsd, label: '', resume: false, concurrency: 1, split: 'all', reps: 1, timeoutMs: LIVE_TIMEOUT_MS }
  let label: string | undefined
  let resume: string | undefined
  const val = (i: number, flag: string): string => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value`)
    return v
  }
  const int = (v: string, flag: string, min: number, max: number): number => {
    const n = Number(v)
    if (!Number.isInteger(n) || n < min || n > max) throw new UsageError(`${flag} must be an integer from ${min} to ${max}`)
    return n
  }
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i]!
    if (f === '--') continue
    else if (f === '--provider' || f === '--budget-usd') i++
    else if (f === '--label') label = checkLabel(val(i++, f))
    else if (f === '--resume') resume = checkLabel(val(i++, f), f)
    else if (f === '--concurrency') a.concurrency = int(val(i++, f), f, 1, 32)
    else if (f === '--max-rpm') a.maxRpm = int(val(i++, f), f, 1, 1_000_000)
    else if (f === '--subset') {
      if (val(i++, f) !== 'smoke') throw new UsageError('--subset must be smoke')
      a.subset = 'smoke'
    } else if (f === '--split') {
      const v = val(i++, f)
      if (v !== 'dev' && v !== 'heldout' && v !== 'all') throw new UsageError('--split must be dev, heldout or all')
      a.split = v
    } else if (f === '--ids') a.ids = val(i++, f).split(',')
    else if (f === '--timeout-ms') a.timeoutMs = int(val(i++, f), f, 1, 600_000)
    else if (f === '--reps' && kind === 'bench') a.reps = int(val(i++, f), f, 1, 20)
    else if (f === '--case-type' && kind === 'eval') a.caseType = val(i++, f)
    else if (f === '--cache') {
      if (val(i++, f) !== 'cold') throw new UsageError('warm runs are not implemented; only --cache cold')
    } else if (f === '--out' || f === '--publish') throw new UsageError(`${f} is not allowed in a live run: output goes to docs/evidence/${kind}-live/<label>/ only`)
    else throw new UsageError(`unknown flag ${f}`)
  }
  if (label && resume && label !== resume) throw new UsageError('--label and --resume name different folders')
  a.resume = resume !== undefined
  a.label = resume ?? label ?? defaultLabel(a.provider, now)
  return a
}

/** The only folder a live run may write to. The label is validated and the real path must stay inside the live root. */
export function confineLive(kind: LiveKind, label: string, repoRoot: string): string {
  checkLabel(label)
  const root = resolve(repoRoot, 'docs', 'evidence', `${kind}-live`)
  const abs = resolve(root, label)
  const rel = relative(root, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new UsageError(`output folder escapes ${kind}-live/ (label ${label})`)
  const real = (p: string): string | undefined => {
    try {
      return realpathSync(p)
    } catch {
      return undefined
    }
  }
  const expectedRoot = join(real(repoRoot) ?? repoRoot, 'docs', 'evidence', `${kind}-live`)
  const realRoot = real(root)
  if (realRoot !== undefined && realRoot !== expectedRoot) throw new UsageError(`${kind}-live/ is a link that leaves docs/evidence/`)
  const realAbs = real(abs)
  if (realAbs !== undefined) {
    const r = relative(expectedRoot, realAbs)
    if (r === '' || r.startsWith('..') || isAbsolute(r)) throw new UsageError(`output folder resolves outside ${kind}-live/ (label ${label})`)
  }
  return abs
}

import { execFileSync } from 'node:child_process'

export interface GitLogEntry {
  sha: string
  /** Commit time, seconds since the epoch. */
  time: number
  files: string[]
}
export const TARGETS_FILE = 'docs/benchmarks/targets.json'
export const RESULT_PATHS = ['docs/evidence/bench/', 'docs/benchmarks/latest.json']

/** The commit that first added the targets file must come before every commit that touches a result file. `log` is newest first. */
export function checkTargetsFirst(log: GitLogEntry[]): { ok: true } | { ok: false; message: string } | { skipped: string } {
  const chronological = [...log].reverse()
  const targetsIdx = chronological.findIndex((e) => e.files.includes(TARGETS_FILE))
  const resultIdx = chronological.findIndex((e) => e.files.some((f) => RESULT_PATHS.some((p) => f === p || f.startsWith(p))))
  if (resultIdx === -1) return { ok: true }
  if (targetsIdx === -1) return { ok: false, message: 'results are committed but the targets file never was' }
  if (targetsIdx >= resultIdx) return { ok: false, message: `targets commit ${chronological[targetsIdx]!.sha} is not before the first results commit ${chronological[resultIdx]!.sha}` }
  return { ok: true }
}

const git = (args: string[], cwd: string): string => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/** Reads the log from git. Returns `skipped` in a shallow clone or outside a repository. */
export function readGitLog(cwd: string): GitLogEntry[] | { skipped: string } {
  try {
    if (git(['rev-parse', '--is-shallow-repository'], cwd).trim() === 'true') return { skipped: 'shallow clone: history is incomplete' }
    const out = git(['log', '--name-only', '--format=@@%H %ct'], cwd)
    return out
      .split('@@')
      .filter(Boolean)
      .map((chunk) => {
        const [head, ...files] = chunk.split('\n')
        const [sha, time] = head!.split(' ')
        return { sha: sha!, time: Number(time), files: files.filter(Boolean) }
      })
  } catch (e) {
    return { skipped: `git history unavailable: ${e instanceof Error ? e.message : String(e)}` }
  }
}

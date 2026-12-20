import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../src/eval/loader.js'

describe('docs/BENCHMARKS.md documents the live runner', () => {
  const md = readFileSync(join(REPO_ROOT, 'docs/BENCHMARKS.md'), 'utf8')
  it.each(['--subset smoke', '--max-rpm', '--resume', '--concurrency', '--budget-usd', 'ASK_AI_BENCH_LIVE_AUTHORIZED=yes', 'PARTIAL: budget reached', 'PARTIAL: provider quota reached', 'priced at list rates', 'docs/evidence/bench-live/<label>/', 'docs/evidence/eval-live/<label>/', 'Infra failures', 'never runs in CI'])('mentions %s', (needle) => {
    expect(md).toContain(needle)
  })
})

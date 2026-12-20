#!/usr/bin/env node
// Quick test run for pull-request CI. The full suite is `npm test` plus `npm run test:smoke-actions`.
//
//   node scripts/ci/quick-test.mjs unit  [base]   unit tests, with a subset of the per-module catalog specs
//   node scripts/ci/quick-test.mjs smoke [base]   smoke suite: A01 of every module, every action of touched modules
//
// `base` is the git ref to diff against (default origin/master). Per-module catalog specs
// (server/test/catalog/**/M01.spec.ts and so on) are about two thirds of the unit run, so quick mode
// runs only the modules the change touches plus a fixed sample. Every other spec always runs.
// When the change touches shared catalog code, test setup or tooling, or the diff cannot be read,
// the full suite runs instead.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const [mode, base = 'origin/master'] = process.argv.slice(2)
if (mode !== 'unit' && mode !== 'smoke') {
  console.error('usage: quick-test.mjs unit|smoke [base]')
  process.exit(2)
}

const ALWAYS = ['01', '13', '25', '40', '50'] // one module per catalog area, every run
const ALL = Array.from({ length: 50 }, (_, i) => String(i + 1).padStart(2, '0'))
const range = (a, b) => ALL.slice(a - 1, b)
const SHARED = [
  [/^server\/src\/catalog\/_commerce\//, range(25, 34)],
  [/^server\/src\/catalog\/_comms\//, range(11, 14)],
  [/^server\/src\/catalog\/_scheduling\//, range(20, 24)],
  [/^server\/src\/catalog\/_content\.ts$/, range(35, 46)],
]
// Changes here can affect every module, so they run everything.
const FULL = [/^server\/src\/catalog\/_/, /^server\/src\/registry\//, /^server\/test\/(helpers|setup\/)/, /^server\/test\/smoke\//,
  /^vitest\.config\./, /^package(-lock)?\.json$/, /^tsconfig/, /^scripts\/ci\//, /^\.github\/workflows\//]
const MODULE_FILE = /(?:^|\/)[Mm](\d{2})(?:[-_.][^/]*)?\.(?:spec\.)?ts$/

function changedFiles() {
  try {
    return execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' }).split('\n').filter(Boolean)
  } catch {
    return null
  }
}

const changed = changedFiles()
let modules = new Set(ALWAYS)
let full = changed === null
let reason = full ? `could not diff against ${base}` : ''
for (const f of changed ?? []) {
  const shared = SHARED.find(([re]) => re.test(f))
  if (shared) { shared[1].forEach((m) => modules.add(m)); continue }
  const hit = FULL.find((re) => re.test(f))
  if (hit) { full = true; reason ||= `changes ${f}`; continue }
  const m = /^server\/(src|test)\/catalog\//.test(f) && f.match(MODULE_FILE)
  if (m) modules.add(m[1])
}
if (full) modules = new Set(ALL)

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.spec.ts') ? [join(dir, e.name)] : [])
}

const summary = []
let result
if (mode === 'unit') {
  const specs = [...walk('server/test'), ...walk('web/test')].filter((f) => !f.endsWith('.smoke.spec.ts'))
  const isModuleSpec = (f) => f.startsWith('server/test/catalog/') && MODULE_FILE.test(f)
  const keep = specs.filter((f) => !isModuleSpec(f) || modules.has(f.match(MODULE_FILE)[1]))
  const moduleSpecs = specs.filter(isModuleSpec)
  summary.push(full
    ? `Unit tests: full suite (${reason}).`
    : `Unit tests: quick run, ${keep.filter(isModuleSpec).length} of ${moduleSpecs.length} module catalog specs (M${[...modules].sort().join(', M')}); every other spec runs.`)
  const args = ['vitest', 'run', '--project', 'server', '--project', 'web', ...(full ? [] : keep)]
  result = spawnSync('npx', args, { stdio: 'inherit' })
} else {
  const env = { ...process.env }
  if (!full) {
    env.ASK_AI_SMOKE_SAMPLE = '1'
    env.ASK_AI_SMOKE_MODULES = [...modules].filter((m) => !ALWAYS.includes(m)).map((m) => `M${m}`).join(',')
  }
  summary.push(full
    ? `Smoke suite: all 500 actions (${reason}).`
    : `Smoke suite: quick run, A01 of every module${env.ASK_AI_SMOKE_MODULES ? ` plus every action of ${env.ASK_AI_SMOKE_MODULES}` : ''}.`)
  result = spawnSync('npx', ['vitest', 'run', '--project', 'smoke'], { stdio: 'inherit', env })
}
summary.push('The full suite is deferred: run the CI workflow by hand with full=true.')
console.log(summary.join('\n'))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.map((l) => `- ${l}`).join('\n') + '\n')
process.exit(result.status ?? 1)

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../..')
const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }

describe('CI gate', () => {
  it('runs the strict catalog check and the smoke suite after the build, in order', () => {
    const order = ['npm run build', 'npm run catalog:check -- --strict', 'npm test', 'npm run test:smoke-actions', 'git diff --exit-code docs/evidence/smoke-actions']
    const at = order.map((cmd) => ci.indexOf(`run: ${cmd}`))
    for (const [i, cmd] of order.entries()) expect(at[i], `${cmd} is missing from ci.yml`).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(ci).not.toMatch(/run: npm run catalog:check\s*$/m)
  })
  it('checks evaluation coverage and runs the mock evaluation after the strict catalog check, and diffs the evidence on the full run', () => {
    const order = ['npm run catalog:check -- --strict', 'npm run eval:coverage', 'npm run eval -- --provider mock']
    const at = order.map((cmd) => ci.indexOf(`run: ${cmd}`))
    for (const [i, cmd] of order.entries()) expect(at[i], `${cmd} is missing from ci.yml`).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(ci).toContain('git diff --exit-code docs/evidence/eval')
  })
  it('runs the demo check in the e2e job after the build', () => {
    const e2e = ci.slice(ci.indexOf('  e2e:'))
    const at = ['npm run build', 'npm run test:e2e', 'npm run demo:check'].map((cmd) => e2e.indexOf(`run: ${cmd}`))
    expect(at.every((i) => i > -1)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })
  it('uploads the report even when a step fails', () => {
    expect(ci).toMatch(/if: always\(\)\s+uses: actions\/upload-artifact@v4/)
  })
  it('keeps the smoke suite out of npm test and runs it through its own script', () => {
    expect(pkg.scripts['test:smoke-actions']).toContain('--project smoke')
    expect(pkg.scripts.test).not.toContain('smoke')
    expect(pkg.scripts.test).toContain('--project server')
  })
})

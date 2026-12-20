import { readFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../../..')
const script = path.join(root, 'scripts/ci/clean-checkout.sh')

describe('clean-checkout script', () => {
  it('lists its steps without side effects', () => {
    const r = spawnSync('bash', [script, '--list'], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout.split('\n').filter(Boolean)).toEqual(expect.arrayContaining(['install', 'build', 'seed', 'health', 'chat', 'reset', 'eval', 'bench', 'test']))
  })

  it('rejects unknown flags', () => {
    expect(spawnSync('bash', [script, '--nope'], { encoding: 'utf8' }).status).toBe(2)
  })

  it('README documents every npm command the script runs', () => {
    const readme = readFileSync(path.join(root, 'README.md'), 'utf8')
    const block = /## Verify a clean checkout[\s\S]*?```bash\n([\s\S]*?)```/.exec(readme)?.[1] ?? ''
    const sh = readFileSync(script, 'utf8')
    const cmds = [...sh.matchAll(/^step \S+\s+run (npm .*)$/gm)].map((m) => (m[1] ?? '').trim())
    expect(cmds.length).toBeGreaterThan(10)
    const documented = block.split('\n').map((l) => l.trim())
    for (const c of cmds) {
      const expected = c.replace(/ --out \S+$/, '')
      expect(documented.some((d) => d.startsWith(expected)), c).toBe(true)
    }
  })

  it('never reads the real environment of the caller', () => {
    const sh = readFileSync(script, 'utf8')
    expect(sh).toContain('env -i')
    expect(sh).not.toMatch(/pkill|killall/)
  })
})

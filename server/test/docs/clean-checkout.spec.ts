import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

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

  describe('fault injection on a stub tree', () => {
    const dirs: string[] = []
    afterEach(() => {
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
    })

    function stub(scripts: Record<string, string>, files: Record<string, string> = {}) {
      const base = mkdtempSync(path.join(tmpdir(), 'cc-fault-'))
      dirs.push(base)
      const src = path.join(base, 'src')
      const scratch = path.join(base, 'tmp')
      mkdirSync(path.join(src, 'scripts/ci'), { recursive: true })
      mkdirSync(scratch)
      copyFileSync(path.join(root, 'scripts/ci/clean-checkout-helper.mjs'), path.join(src, 'scripts/ci/clean-checkout-helper.mjs'))
      writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name: 'stub', scripts }))
      for (const [rel, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(src, rel)), { recursive: true })
        writeFileSync(path.join(src, rel), body)
      }
      return { src, scratch, base }
    }
    const runScript = (src: string, scratch: string, from: string) =>
      spawnSync('bash', [script, '--source', src, '--from', from], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch }, timeout: 60_000 })

    it('reports the failing step, exits nonzero and removes the temp dir', () => {
      const { src, scratch } = stub({ typecheck: 'node -e "process.exit(1)"' })
      const r = runScript(src, scratch, 'typecheck')
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('FAIL typecheck')
      expect(r.stdout).toContain('RESULT FAIL')
      expect(r.stdout).not.toContain('RESULT PASS')
      expect(readdirSync(scratch)).toEqual([])
    })

    it('stops the server it started when a later step fails', () => {
      const base = mkdtempSync(path.join(tmpdir(), 'cc-pid-'))
      dirs.push(base)
      const pidFile = path.join(base, 'pid')
      // The stub server never answers /health, so the wait-health step fails.
      const main = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`
      const { src, scratch } = stub({}, { 'server/dist/main.js': main })
      const r = runScript(src, scratch, 'start-server')
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('FAIL start-server')
      expect(r.stdout).toContain('RESULT FAIL')
      expect(existsSync(pidFile)).toBe(true)
      const pid = Number(readFileSync(pidFile, 'utf8'))
      expect(() => process.kill(pid, 0)).toThrow()
      expect(readdirSync(scratch)).toEqual([])
    }, 60_000)
  })
})

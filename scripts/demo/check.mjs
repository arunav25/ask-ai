// npm run demo:check: seed a fresh temp dir, replay the demo script twice, then prove that altered scripts fail.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from './env.mjs'

if (!existsSync(join(ROOT, 'server/dist/e2e/main.js'))) {
  process.stderr.write('demo:check needs a build. Run "npm run build" first.\n')
  process.exit(1)
}

const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => res(port))
    })
    s.on('error', rej)
  })

const run = (label, extraEnv, dir, port) => {
  const t0 = Date.now()
  const r = spawnSync('node', ['server/dist/cli/reset.js'], { cwd: ROOT, env: { ...process.env, ASK_AI_DATA_DIR: dir }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`reset failed: ${r.stderr}`)
  const p = spawnSync('npx', ['playwright', 'test', '-c', 'playwright.demo.config.ts'], {
    cwd: ROOT,
    env: { ...process.env, ASK_AI_LLM_PROVIDER: 'mock', ASK_AI_DEMO_DIR: dir, ASK_AI_DEMO_PORT: String(port), ...extraEnv },
    encoding: 'utf8',
  })
  const out = `${p.stdout}${p.stderr}`
  process.stdout.write(`${label}: ${p.status === 0 ? 'passed' : 'failed'} in ${((Date.now() - t0) / 1000).toFixed(1)} s\n`)
  return { ok: p.status === 0, out }
}

const dir = mkdtempSync(join(tmpdir(), 'askai-demo-'))
let failed = false
try {
  const port = await freePort()
  for (const n of [1, 2]) {
    const r = run(`replay ${n}`, {}, dir, port)
    if (!r.ok) {
      process.stderr.write(`${r.out.split('\n').find((l) => l.includes('DEMO STEP')) ?? r.out.slice(-2000)}\n`)
      failed = true
      break
    }
  }
  const expected = { prompt: 's3.look', marker: 's2.vague', count: 's3.assign-preview' }
  for (const [m, step] of Object.entries(failed ? {} : expected)) {
    const r = run(`mutation ${m}`, { DEMO_MUTATE: m }, dir, port)
    if (r.ok || !r.out.includes(`DEMO STEP ${step}`)) {
      process.stderr.write(`mutation ${m} must fail on step ${step}, but ${r.ok ? 'the run passed' : 'it failed elsewhere'}\n`)
      failed = true
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.stdout.write(failed ? 'demo:check FAILED\n' : 'demo:check passed\n')
process.exit(failed ? 1 : 0)

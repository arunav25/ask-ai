// npm run demo:start: the scripted e2e server on the demo data dir, mock provider, loopback only.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, e2eServerEnv } from './env.mjs'
import { PID_FILE, assertDemoDir, assertNotRunning } from './guards.mjs'

try {
  if (process.env.NODE_ENV === 'production') throw new Error('refusing NODE_ENV=production')
  const dir = assertDemoDir(process.env.ASK_AI_DEMO_DIR ?? join(ROOT, 'data', 'demo'))
  if (!existsSync(join(ROOT, 'server/dist/e2e/main.js'))) throw new Error('server/dist is missing. Run "npm run build" first')
  mkdirSync(dir, { recursive: true })
  assertNotRunning(dir)
  if (!existsSync(join(dir, 'askai.db'))) {
    const s = spawn('node', ['server/dist/cli/seed.js'], { cwd: ROOT, env: { ...process.env, ASK_AI_DATA_DIR: dir }, stdio: 'inherit' })
    await new Promise((res, rej) => s.on('exit', (c) => (c === 0 ? res() : rej(new Error('seed failed')))))
  }
  const port = Number(process.env.ASK_AI_DEMO_PORT ?? 3200)
  process.stdout.write(`demo server: http://127.0.0.1:${port} (data ${dir})\n`)
  const child = spawn('node', ['server/dist/e2e/main.js'], { cwd: ROOT, env: { ...process.env, ...e2eServerEnv({ port, dataDir: dir }) }, stdio: 'inherit' })
  const pidFile = join(dir, PID_FILE)
  writeFileSync(pidFile, String(child.pid))
  process.on('SIGINT', () => child.kill('SIGTERM'))
  process.on('SIGTERM', () => child.kill('SIGTERM'))
  child.on('exit', (c) => {
    rmSync(pidFile, { force: true })
    process.exit(c ?? 0)
  })
} catch (e) {
  process.stderr.write(`demo:start failed: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
}

// npm run demo:reset: thin wrapper around the existing reset CLI, limited to the demo data dir.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ROOT } from './env.mjs'
import { assertDemoDir, assertNotRunning } from './guards.mjs'

try {
  const dir = assertDemoDir(process.env.ASK_AI_DEMO_DIR ?? join(ROOT, 'data', 'demo'))
  assertNotRunning(dir)
  const r = spawnSync('node', ['server/dist/cli/reset.js'], { cwd: ROOT, env: { ...process.env, ASK_AI_DATA_DIR: dir }, stdio: 'inherit' })
  process.exit(r.status ?? 1)
} catch (e) {
  process.stderr.write(`demo:reset failed: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
}

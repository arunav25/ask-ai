import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { ROOT } from './env.mjs'

/** The demo may only reset <repo>/data/demo or a temp dir named askai-demo-*. Returns the resolved path. */
export function assertDemoDir(dir) {
  if (!dir) throw new Error('demo data dir is empty')
  const abs = resolve(dir)
  const allowedRepo = join(ROOT, 'data', 'demo')
  const inTmp = resolve(abs, '..') === resolve(tmpdir()) && abs.split('/').pop().startsWith('askai-demo-')
  if (abs !== allowedRepo && !inTmp) throw new Error(`refusing ${abs}: the demo dir must be ${allowedRepo} or ${tmpdir()}/askai-demo-*`)
  if (existsSync(abs)) {
    // Only the demo dir itself may not be a symlink. Its parents may be: on macOS the temp dir
    // (/var/folders/...) resolves through /var -> /private/var.
    if (lstatSync(abs).isSymbolicLink() || realpathSync(abs) !== join(realpathSync(dirname(abs)), basename(abs))) {
      throw new Error(`refusing ${abs}: symlinks are not allowed`)
    }
    if (readdirSync(abs).length > 0 && !existsSync(join(abs, 'askai.db'))) throw new Error(`refusing ${abs}: not empty and no askai.db marker`)
  }
  return abs
}

export function assertLoopback(host) {
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error(`refusing HOST ${host}: the demo server is loopback only`)
}

export const PID_FILE = '.demo-server.pid'

/** Refuses a data dir that a running demo server uses. A pid file left by a dead server is removed. */
export function assertNotRunning(dir) {
  const file = join(dir, PID_FILE)
  if (!existsSync(file)) return
  const pid = Number(readFileSync(file, 'utf8').trim())
  let alive = false
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0)
      alive = true
    } catch (e) {
      alive = e?.code === 'EPERM'
    }
  }
  if (alive) throw new Error(`refusing ${dir}: the demo server (pid ${pid}) is running. Stop it first`)
  rmSync(file, { force: true })
}

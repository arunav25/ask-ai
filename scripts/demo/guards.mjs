import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ROOT } from './env.mjs'

/** The demo may only reset <repo>/data/demo or a temp dir named askai-demo-*. Returns the resolved path. */
export function assertDemoDir(dir) {
  if (!dir) throw new Error('demo data dir is empty')
  const abs = resolve(dir)
  const allowedRepo = join(ROOT, 'data', 'demo')
  const inTmp = resolve(abs, '..') === resolve(tmpdir()) && abs.split('/').pop().startsWith('askai-demo-')
  if (abs !== allowedRepo && !inTmp) throw new Error(`refusing ${abs}: the demo dir must be ${allowedRepo} or ${tmpdir()}/askai-demo-*`)
  if (existsSync(abs)) {
    if (lstatSync(abs).isSymbolicLink() || realpathSync(abs) !== abs) throw new Error(`refusing ${abs}: symlinks are not allowed`)
    if (readdirSync(abs).length > 0 && !existsSync(join(abs, 'askai.db'))) throw new Error(`refusing ${abs}: not empty and no askai.db marker`)
  }
  return abs
}

export function assertLoopback(host) {
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error(`refusing HOST ${host}: the demo server is loopback only`)
}

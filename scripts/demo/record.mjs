// npm run demo:record: reset the demo data dir, start the demo server, record the six segments in Chromium, stop the server.
// Usage: node scripts/demo/record.mjs [--smoke]   (smoke: segment 1 only, no length check)
// Mock provider only. The server listens on loopback. Output goes to demo-out/ (gitignored).
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, e2eServerEnv } from './env.mjs'
import { PID_FILE, assertDemoDir, assertNotRunning } from './guards.mjs'
import { lengthGate, mmss, parseMutation, voiceGate } from './recording.mjs'

const OUT = join(ROOT, 'demo-out')
const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0

const portFree = (port) =>
  new Promise((res) => {
    const s = createServer()
    s.once('error', () => res(false))
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)))
  })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** SIGTERM, then SIGKILL after 5 s. Only ever signals the handle that this script spawned. */
async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const done = new Promise((res) => child.once('exit', res))
  child.kill('SIGTERM')
  await Promise.race([done, sleep(5000)])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await done
  }
}

const defaults = () => ({
  out: OUT,
  smoke: false,
  serverCmd: ['node', 'server/dist/e2e/main.js'],
  playwrightCmd: ['npx', 'playwright', 'test', '-c', 'playwright.record.config.ts'],
  reset: (dir) => {
    const r = spawnSync('node', ['scripts/demo/reset.mjs'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ASK_AI_DEMO_DIR: dir } })
    if (r.status !== 0) throw new Error('demo:reset failed')
  },
})

/**
 * Starts the demo server, runs the recorder against it and stops the server in every case (success, failure, SIGINT, SIGTERM).
 * Only the PID of the process that this function spawned is signalled.
 * Returns { code, out } where code is 0 on success.
 */
export async function runWithServer(overrides = {}) {
  const o = { ...defaults(), ...overrides }
  let server
  let pw
  let pidFile
  let signal
  const onSignal = (sig) => {
    signal = sig
    pw?.kill('SIGTERM')
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    parseMutation(process.env.DEMO_MUTATE)
    if (process.env.NODE_ENV === 'production') throw new Error('refusing NODE_ENV=production')
    if (!existsSync(join(ROOT, 'server/dist/e2e/main.js')) && !overrides.serverCmd) throw new Error('server/dist is missing. Run "npm run build" first')
    const dir = assertDemoDir(process.env.ASK_AI_DEMO_DIR ?? join(ROOT, 'data', 'demo'))
    const port = Number(process.env.ASK_AI_DEMO_PORT ?? 3200)
    mkdirSync(dir, { recursive: true })
    assertNotRunning(dir)
    if (!(await portFree(port))) throw new Error(`port ${port} is in use. Stop that server or set ASK_AI_DEMO_PORT (it is not touched)`)
    o.reset(dir)

    const [cmd, ...args] = o.serverCmd
    server = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...e2eServerEnv({ port, dataDir: dir }) }, stdio: ['ignore', 'inherit', 'inherit'] })
    pidFile = join(dir, PID_FILE)
    writeFileSync(pidFile, String(server.pid))
    server.once('error', () => {})
    const deadline = Date.now() + 30_000
    for (;;) {
      if (signal) throw new Error(`interrupted by ${signal}`)
      if (server.exitCode !== null || server.signalCode !== null) throw new Error('the demo server exited before it was ready')
      if (Date.now() > deadline) throw new Error('the demo server did not become ready in 30 s')
      if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) break
      await sleep(250)
    }

    rmSync(o.out, { recursive: true, force: true })
    mkdirSync(o.out, { recursive: true })
    process.stdout.write(`recording${o.smoke ? ' (smoke: segment 1 only)' : ''} from http://127.0.0.1:${port}\n`)
    const [pcmd, ...pargs] = o.playwrightCmd
    pw = spawn(pcmd, pargs, {
      cwd: ROOT,
      env: { ...process.env, ASK_AI_LLM_PROVIDER: 'mock', ASK_AI_DEMO_PORT: String(port), ASK_AI_RECORD_OUT: o.out, ...(o.smoke ? { ASK_AI_RECORD_SMOKE: '1' } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let text = ''
    for (const stream of [pw.stdout, pw.stderr]) {
      stream.on('data', (chunk) => {
        process.stdout.write(chunk)
        text = (text + chunk).slice(-200_000)
      })
    }
    const code = await new Promise((res) => {
      pw.once('error', () => res(1))
      pw.once('exit', (c, s) => res(c ?? (s ? 1 : 0)))
    })
    if (signal) throw new Error(`interrupted by ${signal}`)
    if (code !== 0) {
      const steps = text.split('\n').filter((l) => l.includes('DEMO STEP'))
      throw new Error(steps.length ? [...new Set(steps.map((l) => l.trim()))].join('\n') : `the recording run failed:\n${text.slice(-2500)}`)
    }
    return { code: 0 }
  } catch (e) {
    return { code: signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1, failure: e instanceof Error ? e.message : String(e) }
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    await stopChild(pw)
    await stopChild(server)
    if (pidFile) rmSync(pidFile, { force: true })
  }
}

/** Reads the recorder's output, checks the length, writes the mp4 and the optional voiceover. Returns an exit code. */
function finish(out, smoke) {
  const webm = join(out, 'ask-ai-demo.webm')
  if (!existsSync(webm)) {
    process.stderr.write('demo:record FAILED: no video was written\n')
    return 1
  }
  const { elapsedMs, chapters } = JSON.parse(readFileSync(join(out, 'timing.json'), 'utf8'))
  // Prefer the container duration. Playwright's webm often has none, so fall back to the recorder's own clock.
  let seconds = elapsedMs / 1000
  let source = 'recorder clock'
  if (has('ffprobe')) {
    const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', webm], { encoding: 'utf8' })
    const d = Number.parseFloat(p.stdout)
    if (p.status === 0 && Number.isFinite(d) && d > 0) [seconds, source] = [d, 'ffprobe']
  }
  process.stdout.write(`wrote ${webm} and ${join(out, 'chapters.md')}\n`)
  process.stdout.write(`Recording length: ${mmss(seconds)} (${seconds.toFixed(1)} s, ${source})\n`)
  const gate = lengthGate(seconds, smoke)
  if (!gate.ok) {
    process.stderr.write(`demo:record FAILED: ${gate.reason}\n`)
    return 1
  }

  if (!has('ffmpeg')) process.stdout.write('mp4 skipped: ffmpeg is not on PATH\n')
  else {
    const mp4 = join(out, 'ask-ai-demo.mp4')
    const base = ['-y', '-loglevel', 'error', '-i', webm]
    let args = [...base, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]
    const clips = []
    try {
      const voice = smoke ? { ok: false, reason: 'smoke run' } : voiceGate({ env: process.env, platform: process.platform, has })
      if (voice.ok) {
        for (const [i, c] of chapters.entries()) {
          const f = join(out, `voice-${i + 1}.aiff`)
          clips.push({ f, ms: c.startMs })
          spawnSync('say', ['-o', f, `${c.title}. ${c.narration}`])
        }
        const filter = clips.map((c, i) => `[${i + 1}:a]adelay=${c.ms}|${c.ms}[a${i}]`).join(';') + `;${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0[a]`
        args = [...base, ...clips.flatMap((c) => ['-i', c.f]), '-filter_complex', filter, '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', mp4]
      } else if (process.env.ASK_AI_DEMO_VOICE === '1') process.stdout.write(`voiceover skipped: ${voice.reason}\n`)
      const r = spawnSync('ffmpeg', args, { encoding: 'utf8' })
      if (r.status === 0) process.stdout.write(`wrote ${mp4}\n`)
      else process.stdout.write(`mp4 skipped: ffmpeg failed (${r.stderr.trim().split('\n').pop()})\n`)
    } finally {
      for (const c of clips) rmSync(c.f, { force: true })
    }
  }
  process.stdout.write(smoke ? 'demo:record smoke passed\n' : 'demo:record passed\n')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const smoke = process.argv.includes('--smoke')
  const r = await runWithServer({ smoke })
  if (r.code !== 0) {
    process.stderr.write(`demo:record FAILED: ${r.failure}\n`)
    process.exit(r.code)
  }
  process.exit(finish(OUT, smoke))
}

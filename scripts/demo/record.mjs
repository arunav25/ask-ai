// npm run demo:record: reset the demo data dir, start the demo server, record the six segments in Chromium, stop the server.
// Usage: node scripts/demo/record.mjs [--smoke]   (smoke: segment 1 only, no length check)
// Mock provider only. The server listens on loopback. Output goes to demo-out/ (gitignored).
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { ROOT, e2eServerEnv } from './env.mjs'
import { PID_FILE, assertDemoDir, assertNotRunning } from './guards.mjs'

const smoke = process.argv.includes('--smoke')
const OUT = join(ROOT, 'demo-out')
const MIN_S = 120
const MAX_S = 300
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0

const portFree = (port) =>
  new Promise((res) => {
    const s = createServer()
    s.once('error', () => res(false))
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)))
  })

let child
let pidFile
let failure

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('refusing NODE_ENV=production')
  if (!existsSync(join(ROOT, 'server/dist/e2e/main.js'))) throw new Error('server/dist is missing. Run "npm run build" first')
  const dir = assertDemoDir(process.env.ASK_AI_DEMO_DIR ?? join(ROOT, 'data', 'demo'))
  const port = Number(process.env.ASK_AI_DEMO_PORT ?? 3200)
  mkdirSync(dir, { recursive: true })
  assertNotRunning(dir)
  if (!(await portFree(port))) throw new Error(`port ${port} is in use. Stop that server or set ASK_AI_DEMO_PORT`)

  const reset = spawnSync('node', ['scripts/demo/reset.mjs'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ASK_AI_DEMO_DIR: dir } })
  if (reset.status !== 0) throw new Error('demo:reset failed')

  child = spawn('node', ['server/dist/e2e/main.js'], { cwd: ROOT, env: { ...process.env, ...e2eServerEnv({ port, dataDir: dir }) }, stdio: ['ignore', 'inherit', 'inherit'] })
  let exited = false
  child.on('exit', () => (exited = true))
  pidFile = join(dir, PID_FILE)
  writeFileSync(pidFile, String(child.pid))
  const deadline = Date.now() + 30_000
  for (;;) {
    if (exited) throw new Error('the demo server exited before it was ready')
    if (Date.now() > deadline) throw new Error('the demo server did not become ready in 30 s')
    const ok = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)
    if (ok) break
    await new Promise((r) => setTimeout(r, 250))
  }

  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })
  process.stdout.write(`recording${smoke ? ' (smoke: segment 1 only)' : ''} from http://127.0.0.1:${port}\n`)
  const t = spawnSync('npx', ['playwright', 'test', '-c', 'playwright.record.config.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ASK_AI_LLM_PROVIDER: 'mock', ASK_AI_DEMO_PORT: String(port), ASK_AI_RECORD_OUT: OUT, ...(smoke ? { ASK_AI_RECORD_SMOKE: '1' } : {}) },
  })
  const out = `${t.stdout}${t.stderr}`
  if (t.status !== 0) throw new Error(out.split('\n').find((l) => l.includes('DEMO STEP')) ?? `the recording run failed:\n${out.slice(-2500)}`)
}

try {
  await main()
} catch (e) {
  failure = e instanceof Error ? e.message : String(e)
} finally {
  // Stops only the process that this script started, by its PID.
  if (child && child.exitCode === null) {
    const done = new Promise((res) => child.once('exit', res))
    child.kill('SIGTERM')
    await Promise.race([done, new Promise((r) => setTimeout(r, 5000))])
    if (child.exitCode === null) child.kill('SIGKILL')
  }
  if (pidFile) rmSync(pidFile, { force: true })
}
if (failure) {
  process.stderr.write(`demo:record FAILED: ${failure}\n`)
  process.exit(1)
}

const webm = join(OUT, 'ask-ai-demo.webm')
if (!existsSync(webm)) {
  process.stderr.write('demo:record FAILED: no video was written\n')
  process.exit(1)
}
const { elapsedMs, chapters } = JSON.parse(readFileSync(join(OUT, 'timing.json'), 'utf8'))
// Prefer the container duration. Playwright's webm often has none, so fall back to the recorder's own clock.
let seconds = elapsedMs / 1000
let source = 'recorder clock'
if (has('ffprobe')) {
  const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', webm], { encoding: 'utf8' })
  const d = Number.parseFloat(p.stdout)
  if (p.status === 0 && Number.isFinite(d) && d > 0) [seconds, source] = [d, 'ffprobe']
}

if (has('ffmpeg')) {
  const mp4 = join(OUT, 'ask-ai-demo.mp4')
  const base = ['-y', '-loglevel', 'error', '-i', webm]
  let args = [...base, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]
  if (process.env.ASK_AI_DEMO_VOICE === '1' && !smoke) {
    if (process.platform === 'darwin' && has('say')) {
      const clips = chapters.map((c, i) => {
        const f = join(OUT, `voice-${i + 1}.aiff`)
        spawnSync('say', ['-o', f, `${c.title}. ${c.narration}`])
        return { f, ms: c.startMs }
      })
      const filter = clips.map((c, i) => `[${i + 1}:a]adelay=${c.ms}|${c.ms}[a${i}]`).join(';') + `;${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0[a]`
      args = [...base, ...clips.flatMap((c) => ['-i', c.f]), '-filter_complex', filter, '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', mp4]
    } else process.stdout.write('voiceover skipped: it needs macOS "say" and ffmpeg\n')
  }
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' })
  if (r.status === 0) process.stdout.write(`wrote ${mp4}\n`)
  else process.stdout.write(`mp4 skipped: ffmpeg failed (${r.stderr.trim().split('\n').pop()})\n`)
  for (const c of chapters.keys()) rmSync(join(OUT, `voice-${c + 1}.aiff`), { force: true })
} else process.stdout.write('mp4 skipped: ffmpeg is not on PATH\n')

process.stdout.write(`wrote ${webm} and ${join(OUT, 'chapters.md')}\n`)
process.stdout.write(`Recording length: ${mmss(seconds)} (${seconds.toFixed(1)} s, ${source})\n`)
if (!smoke && (seconds < MIN_S || seconds > MAX_S)) {
  process.stderr.write(`demo:record FAILED: the length ${mmss(seconds)} is outside ${mmss(MIN_S)} to ${mmss(MAX_S)}\n`)
  process.exit(1)
}
process.stdout.write(smoke ? 'demo:record smoke passed\n' : 'demo:record passed\n')

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { benchCaption, limitationFor, SLOT_TITLES, type BenchReport } from '../../../e2e/record/captions.js'
import { SLOTS } from '../../../e2e/demo/script.js'
import { runWithServer } from '../../../scripts/demo/record.mjs'
import { lengthGate, mmss, parseMutation, voiceGate } from '../../../scripts/demo/recording.mjs'

const report = JSON.parse(readFileSync('docs/evidence/bench/report.json', 'utf8')) as BenchReport

describe('recorder length and options', () => {
  it('formats m:ss', () => {
    expect(mmss(245.4)).toBe('4:05')
    expect(mmss(120)).toBe('2:00')
  })

  it('accepts 2:00 to 5:00 and rejects anything else, except in a smoke run', () => {
    expect(lengthGate(120, false).ok).toBe(true)
    expect(lengthGate(300, false).ok).toBe(true)
    expect(lengthGate(59.4, false)).toMatchObject({ ok: false, reason: expect.stringContaining('0:59') as string } as never)
    expect(lengthGate(301, false).ok).toBe(false)
    expect(lengthGate(5, true).ok).toBe(true)
  })

  it('skips the voiceover unless every condition holds', () => {
    const all = () => true
    const on = { ASK_AI_DEMO_VOICE: '1' }
    expect(voiceGate({ env: {}, platform: 'darwin', has: all }).ok).toBe(false)
    expect(voiceGate({ env: on, platform: 'linux', has: all })).toMatchObject({ ok: false, reason: expect.stringContaining('macOS') as string } as never)
    expect(voiceGate({ env: on, platform: 'darwin', has: (c) => c !== 'say' }).ok).toBe(false)
    expect(voiceGate({ env: on, platform: 'darwin', has: (c) => c !== 'ffmpeg' }).ok).toBe(false)
    expect(voiceGate({ env: on, platform: 'darwin', has: all }).ok).toBe(true)
  })

  it('accepts only known mutations', () => {
    expect(parseMutation(undefined)).toBeUndefined()
    expect(parseMutation('prompt')).toBe('prompt')
    expect(() => parseMutation('rm -rf')).toThrow(/invalid DEMO_MUTATE/)
  })
})

describe('captions', () => {
  it('has a title for each of the six segments', () => {
    expect(Object.keys(SLOT_TITLES).sort()).toEqual(SLOTS.map((s) => s.id).sort())
  })

  it('segment 6 shows the mock label, every figure and the limitation', () => {
    const c = benchCaption(report)
    const text = c.lines.join('\n')
    expect(text).toContain('MOCK')
    for (const f of c.figures) expect(text).toContain(f)
    expect(c.limitation).toBe(limitationFor(report))
    expect(c.limitation).toContain('live runs are on the Live tab')
    expect(readFileSync('docs/DEMO.md', 'utf8')).toContain(c.limitation.replace('Limitation: the', 'the').replace(' These are mock figures; live runs are on the Live tab.', '').replace(/\.$/, ''))
  })
})

describe('the caption overlay stays out of the production bundle', () => {
  it('finds the marker in the recorder source (positive control)', () => {
    expect(readFileSync('e2e/record/caption.ts', 'utf8')).toContain('demo-caption')
  })

  it('finds it in no build output', () => {
    const roots = ['web/dist', 'server/dist'].filter((d) => existsSync(d))
    if (roots.length === 0) return // No build yet: nothing to scan. `npm run build` first to run this check.
    const dirs: string[] = [...roots]
    const hits: string[] = []
    while (dirs.length) {
      const d = dirs.pop() as string
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) dirs.push(p)
        else if (/\.(js|mjs|css|html|map)$/.test(e.name) && readFileSync(p, 'utf8').includes('demo-caption')) hits.push(p)
      }
    }
    expect(hits).toEqual([])
  })
})

describe('recorder server lifecycle', () => {
  const FAKE_SERVER = ['node', '-e', "require('http').createServer((q,r)=>r.end('ok')).listen(process.env.PORT,'127.0.0.1')"]
  // The fake recorder notes the server PID (from the pid file the launcher wrote) and then does what the case needs.
  const fakePlaywright = (tail: string): string[] => [
    'node',
    '-e',
    `const fs=require('fs');const pid=fs.readFileSync(process.env.ASK_AI_DEMO_DIR+'/.demo-server.pid','utf8');fs.writeFileSync(process.env.FAKE_PID_OUT,pid);${tail}`,
  ]
  let tmp: string // the demo dir
  let aux: string // the recorder's files, outside the demo dir
  let dir: string
  let port: number
  const saved = { ...process.env }

  const freePort = (): Promise<number> =>
    new Promise((res) => {
      const s = createServer()
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port
        s.close(() => res(p))
      })
    })
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const serverPid = (): number => Number(readFileSync(join(aux, 'pid.txt'), 'utf8'))
  const opts = (cmd: string[]) => ({ out: join(aux, 'out'), serverCmd: FAKE_SERVER, playwrightCmd: cmd, reset: () => {} })

  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'askai-demo-'))
    aux = mkdtempSync(join(tmpdir(), 'askai-aux-'))
    // The demo dir guard accepts only a direct child of the temp dir named askai-demo-*.
    dir = tmp
    writeFileSync(join(dir, 'askai.db'), '') // the marker of a seeded demo dir
    port = await freePort()
    Object.assign(process.env, { ASK_AI_DEMO_DIR: dir, ASK_AI_DEMO_PORT: String(port), FAKE_PID_OUT: join(aux, 'pid.txt') })
  })
  afterEach(() => {
    for (const k of ['ASK_AI_DEMO_DIR', 'ASK_AI_DEMO_PORT', 'FAKE_PID_OUT']) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    rmSync(tmp, { recursive: true, force: true })
    rmSync(aux, { recursive: true, force: true })
  })

  const gone = async (pid: number): Promise<void> => {
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
    expect(alive(pid), 'the server it started is gone').toBe(false)
  }

  it('stops the server it started and removes the pid file after a successful run', async () => {
    const r = await runWithServer(opts(fakePlaywright('process.exit(0)')))
    expect(r.code).toBe(0)
    await gone(serverPid())
    expect(existsSync(join(dir, '.demo-server.pid'))).toBe(false)
  })

  it('reports the failing step and still stops the server', async () => {
    const r = await runWithServer(opts(fakePlaywright("console.log('DEMO STEP s3.look: boom');process.exit(1)")))
    expect(r.code).toBe(1)
    expect(r.failure).toContain('DEMO STEP s3.look')
    await gone(serverPid())
    expect(existsSync(join(dir, '.demo-server.pid'))).toBe(false)
  })

  it('stops the server on SIGINT', async () => {
    const run = runWithServer(opts(fakePlaywright('setInterval(()=>{},1000)')))
    for (let i = 0; i < 100 && !existsSync(join(aux, 'pid.txt')); i++) await new Promise((r) => setTimeout(r, 100))
    process.emit('SIGINT', 'SIGINT')
    const r = await run
    expect(r.code).toBe(130)
    await gone(serverPid())
    expect(existsSync(join(dir, '.demo-server.pid'))).toBe(false)
  })

  describe('refuses without touching a foreign process', () => {
    let foreign: Server | undefined
    afterEach(() => foreign?.close())

    it('when the port is in use', async () => {
      foreign = createServer()
      await new Promise<void>((res) => foreign?.listen(port, '127.0.0.1', res))
      const r = await runWithServer(opts(['node', '-e', 'process.exit(0)']))
      expect(r.code).toBe(1)
      expect(r.failure).toMatch(/port \d+ is in use/)
      expect(foreign.listening).toBe(true)
    })

    it('when a live pid file exists', async () => {
      writeFileSync(join(dir, '.demo-server.pid'), String(process.pid))
      const r = await runWithServer(opts(['node', '-e', 'process.exit(0)']))
      expect(r.code).toBe(1)
      expect(r.failure).toMatch(/is running/)
      expect(alive(process.pid)).toBe(true)
      expect(readFileSync(join(dir, '.demo-server.pid'), 'utf8')).toBe(String(process.pid))
    })
  })
})

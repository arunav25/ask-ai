// Small helpers for scripts/ci/clean-checkout.sh. Run inside the clone.
//   free-port                 print a free local port
//   wait-health <port>        poll GET /health (50 x 200 ms), print the body
//   chat <port>               POST /api/chat and check the mock reply
//   state-hash                print the logical state hash of ASK_AI_DATA_DIR
import net from 'node:net'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const [cmd, arg] = process.argv.slice(2)

if (cmd === 'free-port') {
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => console.log(port))
  })
} else if (cmd === 'wait-health') {
  let body = null
  for (let i = 0; i < 50 && !body; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${arg}/health`)
      if (r.status === 200) body = await r.text()
    } catch {
      /* not up yet */
    }
    if (!body) await new Promise((r) => setTimeout(r, 200))
  }
  if (!body || JSON.parse(body).status !== 'ok') {
    console.error('health check failed')
    process.exit(1)
  }
  console.log(body)
} else if (cmd === 'chat') {
  const r = await fetch(`http://127.0.0.1:${arg}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'clean checkout probe' }),
  })
  const text = await r.text()
  const want = 'Mock reply #1: you said "clean checkout probe"'
  if (r.status !== 200 || !text.includes(JSON.stringify(want).slice(1, -1))) {
    console.error(`chat failed: status ${r.status}`)
    process.exit(1)
  }
  console.log('mock reply ok')
} else if (cmd === 'state-hash') {
  const dist = path.resolve('server/dist/storage')
  const { openDb } = await import(pathToFileURL(path.join(dist, 'db.js')).href)
  const { stateHash } = await import(pathToFileURL(path.join(dist, 'stateHash.js')).href)
  const db = openDb(process.env.ASK_AI_DATA_DIR)
  console.log(stateHash(db))
  db.close?.()
} else {
  console.error('usage: clean-checkout-helper.mjs free-port|wait-health|chat|state-hash')
  process.exit(2)
}

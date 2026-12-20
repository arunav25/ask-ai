#!/usr/bin/env node
// Fails on any high or critical advisory that is not in security/audit-allowlist.json.
// Input: the JSON of `npm audit --json`. Fails closed on missing or unreadable input.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const BLOCKING = new Set(['high', 'critical'])

/** Pure check, exported for the tests. `today` is YYYY-MM-DD. */
export function evaluateAudit(report, allowlist, today) {
  const failures = []
  const used = []
  if (!report || typeof report !== 'object' || typeof report.vulnerabilities !== 'object' || report.vulnerabilities === null) {
    return { ok: false, failures: ['audit report is missing or unreadable'], usedExceptions: [] }
  }
  for (const [name, v] of Object.entries(report.vulnerabilities)) {
    if (!BLOCKING.has(v?.severity)) continue
    const entry = allowlist.find((e) => e.package === name)
    if (!entry) failures.push(`${name} (${v.severity}): no exception`)
    else if (!entry.reason || !entry.reachability) failures.push(`${name}: exception has no reason or reachability`)
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.expires) || entry.expires < today) failures.push(`${name}: exception expired on ${entry.expires}`)
    else used.push(name)
  }
  return { ok: failures.length === 0, failures, usedExceptions: used }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, allowFile = new URL('../../security/audit-allowlist.json', import.meta.url).pathname] = process.argv.slice(2)
  let report
  try {
    report = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    console.error('audit: cannot read the npm audit JSON')
    process.exit(1)
  }
  const allowlist = JSON.parse(readFileSync(allowFile, 'utf8'))
  const res = evaluateAudit(report, allowlist, new Date().toISOString().slice(0, 10))
  for (const f of res.failures) console.error(`audit: ${f}`)
  for (const u of res.usedExceptions) console.log(`audit: documented exception for ${u}`)
  process.exit(res.ok ? 0 : 1)
}

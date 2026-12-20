import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain ES module without types
import { evaluateAudit } from '../../../scripts/audit/check-audit.mjs'

const allowlist = JSON.parse(readFileSync(new URL('../../../security/audit-allowlist.json', import.meta.url), 'utf8')) as Array<Record<string, string>>
const report = (vulns: Record<string, { severity: string }>) => ({ vulnerabilities: vulns })

describe('audit gate (offline)', () => {
  it('fails on an unexcepted high advisory', () => {
    const r = evaluateAudit(report({ leftpad: { severity: 'high' } }), allowlist, '2026-12-20')
    expect(r.ok).toBe(false)
  })
  it('ignores moderate advisories and passes a documented exception', () => {
    expect(evaluateAudit(report({ leftpad: { severity: 'moderate' }, vitest: { severity: 'critical' } }), allowlist, '2026-12-20').ok).toBe(true)
  })
  it('fails on an expired exception', () => {
    expect(evaluateAudit(report({ vitest: { severity: 'critical' } }), allowlist, '2099-01-01').ok).toBe(false)
  })
  it('fails closed on empty or error input', () => {
    expect(evaluateAudit({}, allowlist, '2026-12-20').ok).toBe(false)
    expect(evaluateAudit(null, allowlist, '2026-12-20').ok).toBe(false)
  })
  it('every exception states a reason, reachability and an expiry', () => {
    for (const e of allowlist) {
      expect(e.reason?.length).toBeGreaterThan(20)
      expect(e.reachability?.length).toBeGreaterThan(10)
      expect(e.expires).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })
})

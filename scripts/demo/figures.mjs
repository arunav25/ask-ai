// The exact strings that docs/DEMO.md quotes from docs/evidence/bench/report.json. Read by server/test/demo/doc.spec.ts.
const pct = (v) => `${(v * 100).toFixed(1)}%`
const usd = (micros) => `$${(micros / 1e6).toFixed(6)}`

export function benchFigures(report) {
  const p = report.mock.paths
  const c = report.mock.comparison
  const ms = (path) => {
    const l = p[path].latency.direct.first
    return `${l.p50.value.toFixed(1)} / ${l.p95.value.toFixed(1)}`
  }
  return [
    { id: 'tokens', label: 'Input tokens, relative change', text: `${(c.inputTokens.value * 100).toFixed(1)}%` },
    { id: 'cost', label: 'Cost per successful task, baseline then improved', text: `${usd(p.baseline.spend.perSuccessMicros.value)} to ${usd(p.improved.spend.perSuccessMicros.value)}` },
    { id: 'success', label: 'Task success, baseline then improved', text: `${pct(p.baseline.quality.taskSuccess.value)} to ${pct(p.improved.quality.taskSuccess.value)}` },
    { id: 'latency', label: 'Direct first useful response p50 / p95 ms, baseline then improved', text: `${ms('baseline')} ms to ${ms('improved')} ms` },
  ]
}

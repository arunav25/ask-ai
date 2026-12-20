import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { TARGETS_PATH } from '../../src/bench/cli.js'
import { runBench } from '../../src/bench/runner.js'
import { loadTargets } from '../../src/bench/targets.js'
import { evalRegistry } from '../../src/eval/harness.js'
import { loadDataset } from '../../src/eval/loader.js'
import { runScenario } from '../../src/eval/runner.js'

// Two reads in one request. Their second action ranks below the full schema cut, so the improved path shows it as a stub.
// The planner then makes a correction round. The scripted model must answer it, or the improved run fails with turn0.http.
const IDS = ['E-multi-005', 'E-multi-006', 'E-multi-013']
const ds = loadDataset()
const list = ds.scenarios.filter((s) => IDS.includes(s.id))
const targets = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
const out = mkdtempSync(join(tmpdir(), 'askai-agree-'))
afterAll(() => rmSync(out, { recursive: true, force: true }))

describe('eval and bench agree on multi-module scenarios', () => {
  it('passes every scenario in the eval harness and on both bench paths', async () => {
    expect(list.map((s) => s.id)).toEqual(IDS)
    const registry = await evalRegistry()
    const evalStatus = Object.fromEntries(await Promise.all(list.map(async (s) => [s.id, (await runScenario(s, { revision: ds.revision, timeoutMs: 20_000 }, registry)).status])))
    const traces = await runBench(list, { paths: ['baseline', 'improved'], reps: 1, timeoutMs: 20_000, outDir: out, pricing: targets.pricing, revision: ds.revision })
    const benchStatus = (path: string) => Object.fromEntries(traces.filter((t) => t.path === path).map((t) => [t.scenarioId, t.status]))
    const allPass = Object.fromEntries(IDS.map((id) => [id, 'pass']))
    expect(evalStatus).toEqual(allPass)
    expect(benchStatus('baseline')).toEqual(evalStatus)
    expect(benchStatus('improved')).toEqual(evalStatus)
  }, 120_000)
})

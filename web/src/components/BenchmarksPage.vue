<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ApiError, getLatestBenchmark, getLiveBenchmarks } from '../api/client'
import type { BenchReport, LatencyCell, LiveMaybe, LiveRunSummary, Maybe, Ratio, TargetResult } from '../benchTypes'

type State = 'loading' | 'empty' | 'error' | 'loaded'
const state = ref<State>('loading')
const message = ref('')
const report = ref<BenchReport | null>(null)
const tab = ref<'mock' | 'live'>('mock')
const PATHS = ['baseline', 'improved'] as const
const GROUPS = ['direct', 'complex'] as const
const live = ref<LiveRunSummary[] | null>(null)
const liveError = ref('')

async function loadLive() {
  liveError.value = ''
  try {
    live.value = (await getLiveBenchmarks()).runs
  } catch (e) {
    live.value = null
    liveError.value = e instanceof ApiError ? e.message : 'The live results could not be loaded.'
  }
}

async function load() {
  state.value = 'loading'
  try {
    report.value = await getLatestBenchmark()
    state.value = 'loaded'
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) state.value = 'empty'
    else {
      state.value = 'error'
      message.value = e instanceof ApiError ? e.message : 'The report could not be loaded.'
    }
  }
}
onMounted(() => {
  void load()
  void loadLive()
})

const num = (m: Maybe<number>, digits = 1): string => (m.status === 'measured' ? m.value.toFixed(digits) : m.status)
const ratio = (r: Ratio): string => (r.value === 'undefined' ? 'undefined' : `${(r.value * 100).toFixed(1)}% (${r.num}/${r.den})`)
const usd = (m: Maybe<number>): string => (m.status === 'measured' ? `$${(m.value / 1e6).toFixed(6)}` : m.status)
const cell = (c: LatencyCell): string => `${num(c.p50)} / ${num(c.p95)}${c.lowN ? ' (low n)' : ''}`
const shown = (t: Pick<TargetResult, 'unit'>, m: Maybe<number>): string =>
  m.status !== 'measured' ? m.status : t.unit === 's' ? `${m.value.toFixed(3)} s` : t.unit === 'ratio' ? `${(m.value * 100).toFixed(1)}%` : String(m.value)
const goal = (t: TargetResult): string => `${t.comparator} ${shown(t, { status: 'measured', value: t.threshold })}`
const secs = (m: LiveMaybe): string => (m.status === 'measured' && 'value' in m ? `${(m.value / 1000).toFixed(1)} s` : m.status)
const pct = (r: { num: number; den: number }): string => (r.den ? `${((r.num / r.den) * 100).toFixed(1)}%` : 'undefined')
const cents = (m: LiveMaybe): string => (m.status === 'measured' && 'value' in m ? `$${(m.value / 1e6).toFixed(4)}` : m.status)
const dollars = (micros: number): string => `$${(micros / 1e6).toFixed(2)}`
const rows = computed(() => report.value?.mock.targets ?? [])
</script>

<template>
  <div class="bench">
    <header class="topbar">
      <a href="#/" class="secondary">Back to chat</a>
      <h1>Benchmarks</h1>
    </header>
    <p class="bench-banner" role="note" data-testid="bench-banner">{{ tab === 'live' ? 'LIVE BENCHMARK: REAL MODEL CALLS, LIST-PRICE COST' : 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK' }}</p>
    <main class="bench-main">
      <p v-if="state === 'loading'" role="status">Loading the latest report.</p>
      <div v-else-if="state === 'empty'" data-testid="bench-empty">
        <p>No benchmark report has been generated yet.</p>
        <p>Run <code>npm run bench -- --provider mock --publish</code>.</p>
      </div>
      <div v-else-if="state === 'error'" role="alert" data-testid="bench-error">
        <p>{{ message }}</p>
        <button type="button" @click="load()">Try again</button>
      </div>
      <template v-else-if="report">
        <div role="tablist" aria-label="Result source">
          <button type="button" role="tab" :aria-selected="tab === 'mock'" @click="tab = 'mock'">Mock</button>
          <button type="button" role="tab" :aria-selected="tab === 'live'" @click="tab = 'live'">Live</button>
        </div>

        <section v-if="tab === 'live'" data-testid="bench-live">
          <h2>Live results</h2>
          <div v-if="liveError" role="alert">
            <p>{{ liveError }}</p>
            <button type="button" @click="loadLive()">Try again</button>
          </div>
          <p v-else-if="live === null" role="status">Loading the live runs.</p>
          <p v-else-if="!live.length" data-testid="bench-live-empty">No live run is committed. Live runs need a stated budget: see the README.</p>
          <template v-else>
            <p>
              Each run sent the same scenarios to a real model, on both paths. Cost is at the provider's list prices. Every run's full report, with each missed
              target and failure, is in docs/evidence/bench-live/&lt;run&gt;/ in the repository.
            </p>
            <div class="table-wrap">
              <table data-testid="bench-live-runs">
                <thead>
                  <tr>
                    <th>Run</th><th>Path</th><th>Task success</th><th>Direct first useful p50 / p95</th><th>Complex completion p50 / p95</th><th>Cost per successful task</th>
                  </tr>
                </thead>
                <tbody>
                  <template v-for="r in live" :key="r.name">
                    <tr v-for="(p, i) in PATHS" :key="p">
                      <td v-if="i === 0" rowspan="2">
                        <strong>{{ r.name }}</strong><br />{{ r.provider }} · {{ r.model }}<br />{{ r.scenarios }} scenarios · spent {{ dollars(r.spendMicros) }} · infra failures {{ r.infraFailures }}
                        <template v-if="r.hasRunSettings"><br />Settings: RUN-SETTINGS.md</template>
                      </td>
                      <td>{{ p }}</td>
                      <td>{{ pct(r.paths[p].taskSuccess) }} ({{ r.paths[p].taskSuccess.num }}/{{ r.paths[p].taskSuccess.den }})</td>
                      <td>{{ secs(r.paths[p].directFirstMs.p50) }} / {{ secs(r.paths[p].directFirstMs.p95) }}</td>
                      <td>{{ secs(r.paths[p].complexCompletionMs.p50) }} / {{ secs(r.paths[p].complexCompletionMs.p95) }}</td>
                      <td>{{ cents(r.paths[p].perSuccessMicros) }}</td>
                    </tr>
                  </template>
                </tbody>
              </table>
            </div>
            <h3>Missed targets</h3>
            <ul data-testid="bench-live-missed">
              <li v-for="r in live" :key="r.name">{{ r.name }}: {{ r.missedTargets.length ? r.missedTargets.join(', ') : 'none' }}</li>
            </ul>
          </template>
        </section>

        <template v-else>
          <section>
            <h2>Run</h2>
            <p>{{ report.mock.note }}</p>
            <p>
              Dataset {{ report.meta.datasetVersion }} revision {{ report.meta.datasetRevision }}. Model {{ report.meta.model }}. Repetitions {{ report.meta.reps }}.
              Timeout {{ report.meta.timeoutMs }} ms. Cache: {{ report.meta.cachePolicy }}. Pricing {{ report.meta.pricing.currency }}, source {{ report.meta.pricing.source }}, as of {{ report.meta.pricing.asOf }}.
            </p>
            <p>Command: <code>{{ report.meta.command }}</code></p>
          </section>

          <section>
            <h2>Targets</h2>
            <div class="table-wrap">
              <table data-testid="bench-targets">
                <thead><tr><th>Target</th><th>Goal</th><th>Basis</th><th>Baseline</th><th>Improved</th></tr></thead>
                <tbody>
                  <tr v-for="t in rows" :key="t.id">
                    <td>{{ t.label }}</td>
                    <td>{{ goal(t) }}</td>
                    <td>{{ t.basis }}</td>
                    <td v-for="p in PATHS" :key="p">
                      <template v-if="t.paths[p]">{{ shown(t, t.paths[p]!.value) }} <span class="badge" :data-verdict="t.paths[p]!.verdict">{{ t.paths[p]!.verdict }}</span></template>
                      <template v-else>n/a</template>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <h3>Missed targets</h3>
            <ul v-if="report.mock.missedTargets.length"><li v-for="m in report.mock.missedTargets" :key="m">{{ m }}</li></ul>
            <p v-else>None.</p>
          </section>

          <section>
            <h2>Latency ({{ report.meta.timingNote }})</h2>
            <p>p50 / p95 in ms. n counts every sample. A timeout stays in n.</p>
            <div class="table-wrap">
              <table data-testid="bench-latency">
                <thead><tr><th>Path</th><th>Group</th><th>Clock</th><th>n</th><th>p50 / p95</th><th>Timeouts</th><th>Missing first</th></tr></thead>
                <tbody>
                  <template v-for="p in PATHS" :key="p">
                    <template v-for="g in GROUPS" :key="g">
                      <tr v-for="k in (['first', 'completion'] as const)" :key="k">
                        <td>{{ p }}</td>
                        <td>{{ g }}</td>
                        <td>{{ k === 'first' ? 'first useful response' : 'completion' }}</td>
                        <td>{{ report.mock.paths[p].latency[g][k].n }}</td>
                        <td>{{ cell(report.mock.paths[p].latency[g][k]) }}</td>
                        <td>{{ report.mock.paths[p].latency[g][k].timeouts }}</td>
                        <td>{{ report.mock.paths[p].latency[g][k].missingFirst }}</td>
                      </tr>
                    </template>
                  </template>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2>Tokens, calls and spend (mock-derived estimate, not billing)</h2>
            <div class="table-wrap">
              <table data-testid="bench-spend">
                <thead><tr><th>Measure</th><th>Baseline</th><th>Improved</th></tr></thead>
                <tbody>
                  <tr><td>Requests</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].requests }}</td></tr>
                  <tr><td>Model calls</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].tokens.calls }}</td></tr>
                  <tr><td>Retries</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].tokens.retries }}</td></tr>
                  <tr><td>Input tokens</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].tokens.input }}</td></tr>
                  <tr><td>Output tokens</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].tokens.output }}</td></tr>
                  <tr><td>Cost per request</td><td v-for="p in PATHS" :key="p">{{ usd(report.mock.paths[p].spend.perRequestMicros) }}</td></tr>
                  <tr><td>Cost per successful task</td><td v-for="p in PATHS" :key="p">{{ usd(report.mock.paths[p].spend.perSuccessMicros) }}</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2>Quality</h2>
            <div class="table-wrap">
              <table data-testid="bench-quality">
                <thead><tr><th>Measure</th><th>Baseline</th><th>Improved</th></tr></thead>
                <tbody>
                  <tr><td>Selection</td><td v-for="p in PATHS" :key="p">{{ ratio(report.mock.paths[p].quality.selection) }}</td></tr>
                  <tr><td>Parameters</td><td v-for="p in PATHS" :key="p">{{ ratio(report.mock.paths[p].quality.parameters) }}</td></tr>
                  <tr><td>Final state</td><td v-for="p in PATHS" :key="p">{{ ratio(report.mock.paths[p].quality.finalState) }}</td></tr>
                  <tr><td>Task success</td><td v-for="p in PATHS" :key="p">{{ ratio(report.mock.paths[p].quality.taskSuccess) }}</td></tr>
                  <tr><td>Unconfirmed sensitive mutations</td><td v-for="p in PATHS" :key="p">{{ report.mock.paths[p].quality.unconfirmedSensitive }}</td></tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2>Regressions</h2>
            <ul v-if="report.mock.regressions.length"><li v-for="g in report.mock.regressions" :key="g.kind + g.id">{{ g.id }} ({{ g.kind }}): {{ g.base }} to {{ g.now }}</li></ul>
            <p v-else>None.</p>
            <h2>Failures</h2>
            <ul v-if="report.mock.failures.length"><li v-for="f in report.mock.failures" :key="f.path + f.id">{{ f.path }} {{ f.id }}: {{ f.status }}, {{ f.reason }}</li></ul>
            <p v-else>None.</p>
          </section>

          <section>
            <h2>Limitations</h2>
            <ul><li v-for="l in report.limitations" :key="l">{{ l }}</li></ul>
            <p>Raw report and traces: docs/evidence/bench/ in the repository.</p>
          </section>
        </template>
      </template>
    </main>
  </div>
</template>

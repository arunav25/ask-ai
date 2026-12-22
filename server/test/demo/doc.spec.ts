import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { benchFigures } from '../../../scripts/demo/figures.mjs'
import { BENCH_ROUTE, DUE_DATE, MOCK_TAG_NOTE, SLOTS, STEPS } from '../../../e2e/demo/script.js'

const read = (p: string): string => readFileSync(p, 'utf8')
const doc = read('docs/DEMO.md')
const todo = read('TODO.md')

/** The fenced prompt after `<!-- demo:step id -->`, or undefined when the step has no prompt block. */
function promptOf(id: string): string | undefined {
  const m = doc.match(new RegExp(`<!-- demo:step ${id.replace('.', '\\.')} -->\\n\`\`\`\\n([^\\n]*)\\n\`\`\``))
  return m?.[1]
}

describe('docs/DEMO.md matches the demo script', () => {
  it('has every step and its exact prompt', () => {
    for (const s of STEPS) {
      expect(doc, s.id).toContain(`<!-- demo:step ${s.id} -->`)
      if (s.prompt) expect(promptOf(s.id), s.id).toBe(s.prompt)
      expect(doc, `say ${s.id}`).toContain(s.say.charAt(0).toLowerCase() + s.say.slice(1))
    }
  })

  it('states the expected counts and the due date', () => {
    for (const s of STEPS) if (s.confirmation) expect(doc).toContain(`"${s.confirmation}"`)
    expect(doc).toContain(DUE_DATE)
    expect(doc).toContain(BENCH_ROUTE)
  })

  it('has the mock tag note', () => {
    expect(doc).toContain(MOCK_TAG_NOTE)
  })

  it('has the six timing rows of TODO.md and they add up to four minutes', () => {
    const rows = [...todo.matchAll(/^\| (\d:\d\d)–(\d:\d\d) \| (.+) \|$/gm)].map((m) => ({ start: m[1], end: m[2], show: m[3] }))
    expect(rows).toHaveLength(6)
    expect(SLOTS.map(({ start, end, show }) => ({ start, end, show }))).toEqual(rows)
    for (const r of rows) expect(doc).toContain(`| ${r.start}–${r.end} | ${r.show} |`)
    const sec = (t: string): number => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1])
    expect(SLOTS[0]?.start).toBe('0:00')
    expect(sec(SLOTS[5]?.end ?? '0:00')).toBe(240)
    SLOTS.forEach((s, i) => i > 0 && expect(s.start).toBe(SLOTS[i - 1]?.end))
  })

  it('maps every step to a slot, with unique ids', () => {
    expect(new Set(STEPS.map((s) => s.id)).size).toBe(STEPS.length)
    for (const s of STEPS) expect(SLOTS.map((x) => x.id)).toContain(s.slot)
  })

  it('quotes the benchmark figures from the report, labelled as mock, with live runs pointed to separately', () => {
    const report = JSON.parse(read('docs/evidence/bench/report.json'))
    const latest = JSON.parse(read('docs/benchmarks/latest.json'))
    const figures = benchFigures(report)
    expect(figures).toHaveLength(4)
    for (const f of figures) expect(doc, f.label).toContain(`\`${f.text}\``)
    expect(benchFigures(latest).map((f) => f.text)).toEqual(figures.map((f) => f.text))
    expect(doc).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(doc).toContain('docs/evidence/bench-live/')
    expect(report.limitations).toContain('This report has no live figures. Live runs are in docs/evidence/bench-live/ and on the Live tab of the Benchmarks page.')
  })
})

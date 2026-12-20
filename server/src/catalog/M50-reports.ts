import { defineAction, defineModule } from '../registry/index.js'
import { act } from '../handlers/kit.js'
import * as r from '../handlers/reports.js'

const A = (n: number): string => `M50.A${String(n).padStart(2, '0')}`

export default defineModule({
  id: 'M50',
  name: 'Reports',
  description: 'Query business metrics and manage saved reports.',
  actions: [
    defineAction({ id: A(1), moduleId: 'M50', name: 'Create saved report', description: 'Save a report definition: metric, filters, local date range and optional grouping.', input: r.createInput, output: r.reportOut, effects: ['write'], execute: act(A(1), true, r.createReport) }),
    defineAction({ id: A(2), moduleId: 'M50', name: 'Get report definition', description: 'Read a saved report with its export and schedule counts.', input: r.getInput, output: r.getOutput, effects: ['read'], execute: act(A(2), false, r.getReportDef) }),
    defineAction({ id: A(3), moduleId: 'M50', name: 'List saved reports', description: 'List saved reports, optionally by name text.', input: r.listInput, output: r.listOutput, effects: ['read'], execute: act(A(3), false, r.listReports) }),
    defineAction({ id: A(4), moduleId: 'M50', name: 'Update report filters', description: 'Replace the filters of a saved report. Only fields allowed for the metric are accepted.', input: r.filtersInput, output: r.reportOut, effects: ['write'], execute: act(A(4), true, r.updateFilters) }),
    defineAction({ id: A(5), moduleId: 'M50', name: 'Set report date range', description: 'Set the inclusive local date range. At most 366 days. from must not be after to.', input: r.rangeInput, output: r.reportOut, effects: ['write'], execute: act(A(5), true, r.setRange) }),
    defineAction({ id: A(6), moduleId: 'M50', name: 'Set report grouping', description: 'Group results by a field allowed for the metric, or clear the grouping with null.', input: r.groupingInput, output: r.reportOut, effects: ['write'], execute: act(A(6), true, r.setGrouping) }),
    defineAction({ id: A(7), moduleId: 'M50', name: 'Run report', description: 'Compute figures from stored records for a saved report or an ad hoc definition.', input: r.runInput, output: r.runOutput, effects: ['read'], execute: act(A(7), false, r.runReportAction) }),
    defineAction({ id: A(8), moduleId: 'M50', name: 'Compare report periods', description: 'Run a report for two periods and return the absolute and percent change.', input: r.compareInput, output: r.compareOutput, effects: ['read'], execute: act(A(8), false, r.compareReport) }),
    defineAction({ id: A(9), moduleId: 'M50', name: 'Export report results', description: 'Export results as csv or json. Simulated: stores a local snapshot and writes no file.', input: r.exportInput, output: r.exportOutput, effects: ['external'], execute: act(A(9), true, r.exportReport) }),
    defineAction({ id: A(10), moduleId: 'M50', name: 'Schedule report delivery', description: 'Schedule recurring delivery to 1 to 10 emails. Simulated: stores a local schedule and delivers nothing.', input: r.scheduleInput, output: r.scheduleOutput, effects: ['external'], execute: act(A(10), true, r.scheduleReport) }),
  ],
})

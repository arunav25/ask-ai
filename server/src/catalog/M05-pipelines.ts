import { z } from 'zod'
import type { Pipeline, PipelineStage } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/types.js'
import { fail, mustFind, read, updateRow, write } from './_shared/errors.js'
import { paginate } from './_shared/page.js'
import { expectedVersion, idSchema, pageInput, pageOutput, shortText } from './_shared/schemas.js'
import type { Scope } from './_shared/scope.js'
import { stagesOf } from './_shared/salesHelpers.js'

const prob = z.number().int().min(0).max(100)
const stageOut = z
  .object({ id: z.string(), version: z.number().int(), pipelineId: z.string(), name: z.string(), position: z.number().int(), winProbability: z.number().int() })
  .strict()
const pipelineOut = z
  .object({ id: z.string(), version: z.number().int(), name: z.string(), archived: z.boolean(), isDefault: z.boolean(), stages: z.array(stageOut) })
  .strict()

const stageView = (r: PipelineStage): z.infer<typeof stageOut> => ({ id: r.id, version: r.version, pipelineId: r.pipelineId, name: r.name, position: r.position, winProbability: r.winProbability })
const pipelineView = (s: Scope, p: Pipeline): z.infer<typeof pipelineOut> => ({
  id: p.id, version: p.version, name: p.name, archived: p.archived, isDefault: p.isDefault,
  stages: stagesOf(s, p.id).map(stageView),
})

/** Rewrites positions 1..n in the given order. Two passes avoid the unique (pipeline, position) clash. */
function renumber(s: Scope, orderedIds: string[]): void {
  const repo = s.repos.pipelineStages
  orderedIds.forEach((id, i) => repo.update(id, repo.getOrThrow(id).version, { position: 1000 + i + 1 }))
  orderedIds.forEach((id, i) => repo.update(id, repo.getOrThrow(id).version, { position: i + 1 }))
}

const mustPipeline = (s: Scope, id: string): Pipeline => mustFind(s.repos.pipelines, id, 'Pipeline')
const mustStage = (s: Scope, id: string): PipelineStage => mustFind(s.repos.pipelineStages, id, 'Stage')
const openPipeline = (s: Scope, id: string): Pipeline => {
  const p = mustPipeline(s, id)
  if (p.archived) fail('invalid_state', `Pipeline is archived (id: ${id})`)
  return p
}
const M = 'M05'

export default defineModule({
  id: M,
  name: 'Pipelines',
  description: 'Sales pipelines and their ordered stages with win probabilities.',
  actions: [
    defineAction({
      id: 'M05.A01', moduleId: M, name: 'Create pipeline',
      description: 'Creates a sales pipeline with ordered stages. Use when: setting up a new sales process. Returns: the pipeline with its stages.',
      input: z.object({
        name: shortText,
        stages: z.array(z.object({ name: shortText, winProbability: prob.default(0) }).strict()).min(1).max(20),
      }).strict(),
      output: pipelineOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const p = s.repos.pipelines.insert({ id: s.newId('pipe'), name: i.name })
        const seen = new Set<string>()
        i.stages.forEach((st, n) => {
          if (seen.has(st.name.toLowerCase())) fail('duplicate', `Stage name is repeated (id: ${p.id})`)
          seen.add(st.name.toLowerCase())
          s.repos.pipelineStages.insert({ id: s.newId('stage'), pipelineId: p.id, name: st.name, position: n + 1, winProbability: st.winProbability })
        })
        return pipelineView(s, p)
      }),
    }),
    defineAction({
      id: 'M05.A02', moduleId: M, name: 'Get pipeline configuration',
      description: 'Returns one pipeline with its ordered stages. Use when: viewing stages or probabilities. Returns: the pipeline with stages.',
      input: z.object({ pipelineId: idSchema }).strict(),
      output: pipelineOut,
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => pipelineView(s, mustPipeline(s, i.pipelineId))),
    }),
    defineAction({
      id: 'M05.A03', moduleId: M, name: 'List pipelines',
      description: 'Lists pipelines by name. Use when: choosing a pipeline, seeing what exists. Returns: a page of pipeline summaries.',
      input: z.object({ includeArchived: z.boolean().default(false), ...pageInput }).strict(),
      output: pageOutput(z.object({ id: z.string(), version: z.number().int(), name: z.string(), archived: z.boolean(), isDefault: z.boolean(), stageCount: z.number().int() }).strict()),
      effects: ['read'],
      execute: (i, ctx) => read(ctx, (s) => paginate(s, {
        select: 'p.id, p.version, p.name, p.archived, p.is_default, (SELECT COUNT(*) FROM pipeline_stages st WHERE st.pipeline_id = p.id) AS stage_count',
        from: 'pipelines p',
        where: i.includeArchived ? 'p.workspace_id = ?' : 'p.workspace_id = ? AND p.archived = 0',
        params: [s.ws],
        order: 'p.name, p.id',
        map: (r) => ({ id: String(r.id), version: Number(r.version), name: String(r.name), archived: r.archived === 1, isDefault: r.is_default === 1, stageCount: Number(r.stage_count) }),
      }, i)),
    }),
    defineAction({
      id: 'M05.A04', moduleId: M, name: 'Rename pipeline',
      description: 'Renames a pipeline. Use when: fixing or changing a pipeline name. Returns: the updated pipeline.',
      input: z.object({ pipelineId: idSchema, name: shortText, expectedVersion }).strict(),
      output: pipelineOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => pipelineView(s, updateRow(s.repos.pipelines, mustPipeline(s, i.pipelineId), i.expectedVersion, { name: i.name }))),
    }),
    defineAction({
      id: 'M05.A05', moduleId: M, name: 'Archive pipeline',
      description: 'Archives a pipeline. Refused for the default pipeline or one with open opportunities. Use when: retiring a pipeline. Returns: the archived pipeline.',
      input: z.object({ pipelineId: idSchema, expectedVersion }).strict(),
      output: pipelineOut,
      effects: ['destructive'],
      execute: (i, ctx) => write(ctx, (s) => {
        const p = mustPipeline(s, i.pipelineId)
        if (p.isDefault) fail('invalid_state', `The default pipeline cannot be archived (id: ${p.id})`)
        if (p.archived) fail('invalid_state', `Pipeline is already archived (id: ${p.id})`)
        if (s.repos.opportunities.count({ pipelineId: p.id, status: 'open' }) > 0) fail('invalid_state', `Pipeline has open opportunities (id: ${p.id})`)
        return pipelineView(s, updateRow(s.repos.pipelines, p, i.expectedVersion, { archived: true }))
      }),
    }),
    defineAction({
      id: 'M05.A06', moduleId: M, name: 'Add pipeline stage',
      description: 'Adds a stage at the end or at a position. Use when: extending a pipeline. Returns: the pipeline with its stages.',
      input: z.object({ pipelineId: idSchema, name: shortText, position: z.number().int().min(1).optional(), winProbability: prob.default(0) }).strict(),
      output: pipelineOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const p = openPipeline(s, i.pipelineId)
        const order = stagesOf(s, p.id).map((x) => x.id)
        if (i.position !== undefined && i.position > order.length + 1) fail('invalid_input', `Position is beyond the last stage (id: ${p.id})`)
        const st = s.repos.pipelineStages.insert({ id: s.newId('stage'), pipelineId: p.id, name: i.name, position: order.length + 1, winProbability: i.winProbability })
        order.splice((i.position ?? order.length + 1) - 1, 0, st.id)
        renumber(s, order)
        return pipelineView(s, p)
      }),
    }),
    defineAction({
      id: 'M05.A07', moduleId: M, name: 'Rename pipeline stage',
      description: 'Renames a stage. Use when: fixing a stage label. Returns: the updated stage.',
      input: z.object({ stageId: idSchema, name: shortText, expectedVersion }).strict(),
      output: stageOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => stageView(updateRow(s.repos.pipelineStages, mustStage(s, i.stageId), i.expectedVersion, { name: i.name }))),
    }),
    defineAction({
      id: 'M05.A08', moduleId: M, name: 'Reorder pipeline stages',
      description: 'Sets the stage order. Must list every current stage id once. Use when: moving stages around. Returns: the pipeline with its stages.',
      input: z.object({ pipelineId: idSchema, stageIds: z.array(idSchema).min(1).max(50) }).strict(),
      output: pipelineOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => {
        const p = mustPipeline(s, i.pipelineId)
        const current = stagesOf(s, p.id).map((x) => x.id)
        const given = new Set(i.stageIds)
        if (given.size !== i.stageIds.length || given.size !== current.length || current.some((c) => !given.has(c))) {
          fail('invalid_input', `stageIds must list each current stage exactly once (id: ${p.id})`)
        }
        renumber(s, i.stageIds)
        return pipelineView(s, p)
      }),
    }),
    defineAction({
      id: 'M05.A09', moduleId: M, name: 'Remove empty pipeline stage',
      description: 'Deletes a stage that no opportunity uses and closes the gap. Use when: dropping an unused stage. Returns: removed id and stages left.',
      input: z.object({ stageId: idSchema }).strict(),
      output: z.object({ removedStageId: z.string(), pipelineId: z.string(), remaining: z.number().int() }).strict(),
      effects: ['destructive'],
      execute: (i, ctx) => write(ctx, (s) => {
        const st = mustStage(s, i.stageId)
        if (s.repos.opportunities.count({ stageId: st.id }) > 0) fail('invalid_state', `Stage still has opportunities (id: ${st.id})`)
        const order = stagesOf(s, st.pipelineId).map((x) => x.id)
        if (order.length === 1) fail('invalid_state', `A pipeline needs at least one stage (id: ${st.id})`)
        s.db.run('DELETE FROM pipeline_stages WHERE id = ? AND workspace_id = ?', st.id, s.ws)
        const left = order.filter((x) => x !== st.id)
        renumber(s, left)
        return { removedStageId: st.id, pipelineId: st.pipelineId, remaining: left.length }
      }),
    }),
    defineAction({
      id: 'M05.A10', moduleId: M, name: 'Set stage win probability',
      description: 'Sets a stage win probability, 0 to 100. Use when: tuning forecasts. Returns: the updated stage.',
      input: z.object({ stageId: idSchema, winProbability: prob, expectedVersion }).strict(),
      output: stageOut,
      effects: ['write'],
      execute: (i, ctx) => write(ctx, (s) => stageView(updateRow(s.repos.pipelineStages, mustStage(s, i.stageId), i.expectedVersion, { winProbability: i.winProbability }))),
    }),
  ],
})

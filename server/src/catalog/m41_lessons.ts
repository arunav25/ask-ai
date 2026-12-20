import { z } from 'zod'
import { COMPLETION_KINDS, LESSON_STATUSES, type Lesson, RELEASE_MODES } from '../domain/batchG.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M41'
const lessonOut = z.object({
  id: z.string(), version: z.number().int(), courseId: z.string(), sectionId: z.string(), title: z.string(), content: z.string(),
  position: z.number().int(), status: z.enum(LESSON_STATUSES),
  release: z.object({ mode: z.enum(RELEASE_MODES), releaseAt: z.string().nullable(), offsetDays: z.number().int().nullable() }),
  completion: z.object({ kind: z.enum(COMPLETION_KINDS), threshold: z.number().int().nullable() }),
  mediaAssetId: z.string().nullable(),
})
const toLesson = (l: Lesson) => ({
  id: l.id, version: l.version, courseId: l.courseId, sectionId: l.sectionId, title: l.title, content: l.content, position: l.position, status: l.status,
  release: { mode: l.releaseMode, releaseAt: l.releaseAt, offsetDays: l.releaseOffsetDays },
  completion: { kind: l.completionKind, threshold: l.completionThreshold },
  mediaAssetId: l.mediaAssetId,
})
const title = z.string().trim().min(1).max(200)
const content = z.string().max(10000)

type Repos = ReturnType<typeof kit>['r']
function editable(r: Repos, l: Lesson): void {
  if (need(r.courses, l.courseId, 'courseId').status === 'archived') throw invalid('course_archived', 'The course is archived.')
}
const nextPosition = (r: Repos, sectionId: string): number => Math.max(0, ...r.lessons.list({ where: { sectionId } }).map((l) => l.position)) + 1

/** Loads a lesson, checks the expected version and that its course is not archived. */
function load(r: Repos, lessonId: string, expected: number | undefined): Lesson {
  const l = need(r.lessons, lessonId, 'lessonId')
  checkVersion(l, expected)
  editable(r, l)
  return l
}

export default defineModule({
  id: M,
  name: 'Lessons',
  description: 'Manage lesson content and completion conditions.',
  actions: [
    defineAction({
      id: 'M41.A01', moduleId: M, name: 'Create lesson',
      description: 'Create a draft lesson at the end of a course section.',
      input: z.strictObject({ courseId: id, sectionId: id, title, content: content.optional() }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          if (c.status === 'archived') throw invalid('course_archived', 'The course is archived.')
          const s = need(r.courseSections, input.sectionId, 'sectionId')
          if (s.courseId !== c.id) throw invalid('section_not_in_course', 'The section belongs to another course.')
          return toLesson(r.lessons.insert({
            courseId: c.id, sectionId: s.id, title: input.title, content: input.content ?? '', position: nextPosition(r, s.id), status: 'draft',
            releaseMode: 'immediate', releaseAt: null, releaseOffsetDays: null, completionKind: 'manual', completionThreshold: null, mediaAssetId: null,
          }))
        })
      },
    }),
    defineAction({
      id: 'M41.A02', moduleId: M, name: 'Get lesson details',
      description: 'Get one lesson with its content, release schedule, completion criteria and media reference.',
      input: z.strictObject({ lessonId: id }),
      output: lessonOut,
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return toLesson(need(r.lessons, input.lessonId, 'lessonId'))
      },
    }),
    defineAction({
      id: 'M41.A03', moduleId: M, name: 'Search lessons',
      description: 'Search lessons by course, title text and status, returning summaries without content.',
      input: z.strictObject({ courseId: id.optional(), query: z.string().trim().min(1).max(100).optional(), status: z.enum(LESSON_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), courseId: z.string(), sectionId: z.string(), title: z.string(), status: z.enum(LESSON_STATUSES), position: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.courseId) { where.push('t.course_id = ?'); params.push(input.courseId) }
        if (input.query) { where.push("t.title LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.course_id AS courseId, t.section_id AS sectionId, t.title AS title, t.status AS status, t.position AS position',
          from: 'lessons t', where, params, order: 't.course_id, t.section_id, t.position, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M41.A04', moduleId: M, name: 'Update lesson content',
      description: 'Change the title or body text of a lesson.',
      input: z.strictObject({ lessonId: id, title: title.optional(), content: content.optional(), expectedVersion: ver })
        .refine((v) => v.title !== undefined || v.content !== undefined, { message: 'Give a title or content', path: ['title'] }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          return toLesson(patch(r.lessons, l, input.expectedVersion, { ...(input.title !== undefined && { title: input.title }), ...(input.content !== undefined && { content: input.content }) }))
        })
      },
    }),
    defineAction({
      id: 'M41.A05', moduleId: M, name: 'Attach lesson media',
      description: 'Attach a media asset reference to a lesson.',
      input: z.strictObject({ lessonId: id, mediaAssetId: id, expectedVersion: ver }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        // The reference is stored without a foreign key. Validate it against media assets once that module exists.
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          return toLesson(patch(r.lessons, l, input.expectedVersion, { mediaAssetId: input.mediaAssetId }))
        })
      },
    }),
    defineAction({
      id: 'M41.A06', moduleId: M, name: 'Move lesson to course section',
      description: 'Move a lesson into another section of the same course, at the end or at a given position.',
      input: z.strictObject({ lessonId: id, sectionId: id, position: z.number().int().min(1).max(1000).optional(), expectedVersion: ver }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          const s = need(r.courseSections, input.sectionId, 'sectionId')
          if (s.courseId !== l.courseId) throw invalid('section_not_in_course', 'The section belongs to another course.')
          return toLesson(patch(r.lessons, l, input.expectedVersion, { sectionId: s.id, position: input.position ?? nextPosition(r, s.id) }))
        })
      },
    }),
    defineAction({
      id: 'M41.A07', moduleId: M, name: 'Set lesson release schedule',
      description: 'Set when a lesson becomes available: immediately, on a fixed date, or some days after enrollment.',
      input: z.strictObject({
        lessonId: id, mode: z.enum(RELEASE_MODES), releaseAt: iso.optional().describe('ISO-8601 UTC instant, for fixed_date'),
        offsetDays: z.number().int().min(0).max(3650).optional().describe('for days_after_enrollment'), expectedVersion: ver,
      }).superRefine((v, c) => {
        if (v.mode === 'fixed_date' && v.releaseAt === undefined) c.addIssue({ code: 'custom', message: 'releaseAt is required for fixed_date', path: ['releaseAt'] })
        if (v.mode === 'days_after_enrollment' && v.offsetDays === undefined) c.addIssue({ code: 'custom', message: 'offsetDays is required for days_after_enrollment', path: ['offsetDays'] })
      }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          return toLesson(patch(r.lessons, l, input.expectedVersion, {
            releaseMode: input.mode,
            releaseAt: input.mode === 'fixed_date' ? (input.releaseAt ?? null) : null,
            releaseOffsetDays: input.mode === 'days_after_enrollment' ? (input.offsetDays ?? null) : null,
          }))
        })
      },
    }),
    defineAction({
      id: 'M41.A08', moduleId: M, name: 'Set lesson completion criteria',
      description: 'Set how a learner completes a lesson: manual mark, viewing, or a quiz with a pass threshold.',
      input: z.strictObject({ lessonId: id, kind: z.enum(COMPLETION_KINDS), threshold: z.number().int().min(1).max(100).optional().describe('pass percent, for quiz'), expectedVersion: ver })
        .superRefine((v, c) => {
          if (v.kind === 'quiz' && v.threshold === undefined) c.addIssue({ code: 'custom', message: 'threshold is required for quiz', path: ['threshold'] })
        }),
      output: lessonOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          return toLesson(patch(r.lessons, l, input.expectedVersion, { completionKind: input.kind, completionThreshold: input.kind === 'quiz' ? (input.threshold ?? null) : null }))
        })
      },
    }),
    defineAction({
      id: 'M41.A09', moduleId: M, name: 'Publish lesson',
      description: 'Publish a lesson so enrolled learners can see and complete it.',
      input: z.strictObject({ lessonId: id, expectedVersion: ver }),
      output: lessonOut,
      // external: publishing makes the lesson visible to learners.
      effects: ['external'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          if (l.status === 'published') return toLesson(l)
          return toLesson(patch(r.lessons, l, input.expectedVersion, { status: 'published' }))
        })
      },
    }),
    defineAction({
      id: 'M41.A10', moduleId: M, name: 'Unpublish lesson',
      description: 'Return a published lesson to draft. Recorded completions are kept.',
      input: z.strictObject({ lessonId: id, expectedVersion: ver }),
      output: lessonOut,
      // write: reversible, and it only reduces what learners can see.
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = load(r, input.lessonId, input.expectedVersion)
          if (l.status === 'draft') return toLesson(l)
          return toLesson(patch(r.lessons, l, input.expectedVersion, { status: 'draft' }))
        })
      },
    }),
  ],
})

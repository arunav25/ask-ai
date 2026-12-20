import { z } from 'zod'
import { COURSE_STATUSES, type Course, wouldCreateCycle } from '../domain/batchG.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M40'
const courseOut = z.object({
  id: z.string(), version: z.number().int(), title: z.string(), description: z.string(),
  status: z.enum(COURSE_STATUSES), instructorUserId: z.string().nullable(), publishedAt: z.string().nullable(),
})
const toCourse = (c: Course) => ({ id: c.id, version: c.version, title: c.title, description: c.description, status: c.status, instructorUserId: c.instructorUserId, publishedAt: c.publishedAt })
const title = z.string().trim().min(1).max(200)
const description = z.string().max(2000)
const sectionOut = z.object({ id: z.string(), title: z.string(), position: z.number().int() })

export default defineModule({
  id: M,
  name: 'Courses',
  description: 'Configure learning programs and their structure.',
  actions: [
    defineAction({
      id: 'M40.A01', moduleId: M, name: 'Create course',
      description: 'Create a draft course with a title, optional description and optional instructor.',
      input: z.strictObject({ title, description: description.optional(), instructorUserId: id.optional() }),
      output: courseOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          if (input.instructorUserId) activeUser(r, input.instructorUserId, 'instructorUserId')
          return toCourse(r.courses.insert({ title: input.title, description: input.description ?? '', status: 'draft', instructorUserId: input.instructorUserId ?? null, publishedAt: null }))
        })
      },
    }),
    defineAction({
      id: 'M40.A02', moduleId: M, name: 'Get course details',
      description: 'Get one course with its sections, prerequisite course IDs and lesson counts.',
      input: z.strictObject({ courseId: id }),
      output: courseOut.extend({
        sections: z.array(sectionOut), prerequisiteCourseIds: z.array(z.string()),
        lessonCount: z.object({ total: z.number().int(), published: z.number().int() }),
      }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const c = need(r.courses, input.courseId, 'courseId')
        const sections = r.courseSections.list({ where: { courseId: c.id }, orderBy: 'position' }).map((s) => ({ id: s.id, title: s.title, position: s.position }))
        const prerequisiteCourseIds = r.coursePrerequisites.list({ where: { courseId: c.id }, orderBy: 'createdAt' }).map((p) => p.prerequisiteCourseId).sort()
        return {
          ...toCourse(c), sections, prerequisiteCourseIds,
          lessonCount: { total: r.lessons.count({ courseId: c.id }), published: r.lessons.count({ courseId: c.id, status: 'published' }) },
        }
      },
    }),
    defineAction({
      id: 'M40.A03', moduleId: M, name: 'Search courses',
      description: 'Search courses by title text and status, returning a page of summaries.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), status: z.enum(COURSE_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), title: z.string(), status: z.enum(COURSE_STATUSES), lessonCount: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("t.title LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.title AS title, t.status AS status, (SELECT COUNT(*) FROM lessons l WHERE l.course_id = t.id) AS lessonCount',
          from: 'courses t', where, params, order: 't.title, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M40.A04', moduleId: M, name: 'Update course details',
      description: 'Change the title or description of a non-archived course.',
      input: z.strictObject({ courseId: id, title: title.optional(), description: description.optional(), expectedVersion: ver })
        .refine((v) => v.title !== undefined || v.description !== undefined, { message: 'Give a title or a description', path: ['title'] }),
      output: courseOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          if (c.status === 'archived') throw invalid('course_archived', 'An archived course cannot be edited.')
          return toCourse(patch(r.courses, c, input.expectedVersion, { ...(input.title !== undefined && { title: input.title }), ...(input.description !== undefined && { description: input.description }) }))
        })
      },
    }),
    defineAction({
      id: 'M40.A05', moduleId: M, name: 'Add course section',
      description: 'Append a titled section to the end of a course.',
      input: z.strictObject({ courseId: id, title, expectedVersion: ver }),
      output: z.object({ section: sectionOut, courseVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          if (c.status === 'archived') throw invalid('course_archived', 'An archived course cannot be edited.')
          const last = Math.max(0, ...r.courseSections.list({ where: { courseId: c.id } }).map((s) => s.position))
          const s = r.courseSections.insert({ courseId: c.id, title: input.title, position: last + 1 })
          const bumped = patch(r.courses, c, input.expectedVersion, {})
          return { section: { id: s.id, title: s.title, position: s.position }, courseVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M40.A06', moduleId: M, name: 'Reorder course sections',
      description: 'Set the order of all sections of a course from a full list of section IDs.',
      input: z.strictObject({ courseId: id, sectionIds: z.array(id).min(1).max(100), expectedVersion: ver }),
      output: z.object({ sections: z.array(sectionOut), courseVersion: z.number().int() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          const current = r.courseSections.list({ where: { courseId: c.id } })
          const given = new Set(input.sectionIds)
          const same = given.size === input.sectionIds.length && given.size === current.length && current.every((s) => given.has(s.id))
          if (!same) throw invalid('not_a_permutation', 'sectionIds must list every section of the course exactly once.')
          const byId = new Map(current.map((s) => [s.id, s]))
          input.sectionIds.forEach((sid, i) => {
            const s = byId.get(sid)!
            if (s.position !== i + 1) r.courseSections.update(s.id, s.version, { position: i + 1 })
          })
          const bumped = patch(r.courses, c, input.expectedVersion, {})
          const sections = r.courseSections.list({ where: { courseId: c.id }, orderBy: 'position' }).map((s) => ({ id: s.id, title: s.title, position: s.position }))
          return { sections, courseVersion: bumped.version }
        })
      },
    }),
    defineAction({
      id: 'M40.A07', moduleId: M, name: 'Assign course instructor',
      description: 'Assign an active user as the instructor of a course.',
      input: z.strictObject({ courseId: id, instructorUserId: id, expectedVersion: ver }),
      output: courseOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          activeUser(r, input.instructorUserId, 'instructorUserId')
          return toCourse(patch(r.courses, c, input.expectedVersion, { instructorUserId: input.instructorUserId }))
        })
      },
    }),
    defineAction({
      id: 'M40.A08', moduleId: M, name: 'Set course prerequisites',
      description: 'Replace the set of prerequisite courses a learner must complete before enrolling in a course.',
      input: z.strictObject({ courseId: id, prerequisiteCourseIds: z.array(id).max(10), expectedVersion: ver }),
      output: z.object({ courseId: z.string(), courseVersion: z.number().int(), prerequisiteCourseIds: z.array(z.string()) }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          const ids = [...new Set(input.prerequisiteCourseIds)].sort()
          for (const pid of ids) {
            const p = need(r.courses, pid, 'prerequisiteCourseIds')
            if (p.status === 'archived') throw invalid('prerequisite_archived', 'An archived course cannot be a prerequisite.', { courseId: pid })
          }
          const edges = r.coursePrerequisites.list().map((e) => [e.courseId, e.prerequisiteCourseId] as const)
          if (wouldCreateCycle(edges, c.id, ids)) throw invalid('prerequisite_cycle', 'These prerequisites would create a cycle.')
          r.deletePrerequisites(c.id)
          for (const pid of ids) r.coursePrerequisites.insert({ courseId: c.id, prerequisiteCourseId: pid })
          const bumped = patch(r.courses, c, input.expectedVersion, {})
          return { courseId: c.id, courseVersion: bumped.version, prerequisiteCourseIds: ids }
        })
      },
    }),
    defineAction({
      id: 'M40.A09', moduleId: M, name: 'Publish course',
      description: 'Publish a course so learners can enroll. It needs a section and a published lesson.',
      input: z.strictObject({ courseId: id, expectedVersion: ver }),
      output: courseOut,
      // external: publishing makes the course visible to learners.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          if (c.status === 'archived') throw invalid('course_archived', 'An archived course cannot be published.')
          if (c.status === 'published') return toCourse(c)
          if (r.courseSections.count({ courseId: c.id }) === 0) throw invalid('no_sections', 'Add a section before publishing.')
          if (r.lessons.count({ courseId: c.id, status: 'published' }) === 0) throw invalid('no_published_lessons', 'Publish a lesson before publishing the course.')
          return toCourse(patch(r.courses, c, input.expectedVersion, { status: 'published', publishedAt: iso() }))
        })
      },
    }),
    defineAction({
      id: 'M40.A10', moduleId: M, name: 'Archive course',
      description: 'Archive a course so it can no longer be edited or enrolled in. Existing enrollments are kept.',
      input: z.strictObject({ courseId: id, expectedVersion: ver }),
      output: courseOut.extend({ activeEnrollments: z.number().int() }),
      // destructive: removes the course from learners and blocks further edits.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.courses, input.courseId, 'courseId')
          checkVersion(c, input.expectedVersion)
          const out = c.status === 'archived' ? c : patch(r.courses, c, input.expectedVersion, { status: 'archived' })
          return { ...toCourse(out), activeEnrollments: r.enrollments.count({ courseId: c.id, status: 'active' }) }
        })
      },
    }),
  ],
})

function activeUser(r: ReturnType<typeof kit>['r'], userId: string, field: string): void {
  const u = need(r.users, userId, field)
  if (!u.active) throw invalid('instructor_inactive', 'The instructor must be an active user.', { field })
}

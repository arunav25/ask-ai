import { z } from 'zod'
import { ENROLLMENT_STATUSES, type Enrollment, certificateSerial, isExpired, isLessonReleased, progressPercent } from '../domain/batchG.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M42'
type Repos = ReturnType<typeof kit>['r']
const enrollmentOut = z.object({
  id: z.string(), version: z.number().int(), contactId: z.string(), courseId: z.string(), status: z.enum(ENROLLMENT_STATUSES),
  invoiceId: z.string().nullable(), enrolledAt: z.string(), expiresAt: z.string().nullable(), completedAt: z.string().nullable(),
})
const toEnrollment = (e: Enrollment) => ({
  id: e.id, version: e.version, contactId: e.contactId, courseId: e.courseId, status: e.status, invoiceId: e.invoiceId,
  enrolledAt: e.enrolledAt, expiresAt: e.expiresAt, completedAt: e.completedAt,
})

function progressOf(r: Repos, e: Enrollment): { percent: number; completed: number; total: number; nextLessonId: string | null } {
  const lessons = r.lessons.list({ where: { courseId: e.courseId, status: 'published' } })
  const sections = new Map(r.courseSections.list({ where: { courseId: e.courseId } }).map((s) => [s.id, s.position]))
  lessons.sort((a, b) => (sections.get(a.sectionId) ?? 0) - (sections.get(b.sectionId) ?? 0) || a.position - b.position || a.id.localeCompare(b.id))
  const done = new Set(r.lessonCompletions.list({ where: { enrollmentId: e.id } }).map((c) => c.lessonId))
  const ids = lessons.map((l) => l.id)
  return {
    percent: progressPercent(ids, done),
    completed: ids.filter((i) => done.has(i)).length,
    total: ids.length,
    nextLessonId: ids.find((i) => !done.has(i)) ?? null,
  }
}

export default defineModule({
  id: M,
  name: 'Enrollments',
  description: 'Manage learner access and learning progress.',
  actions: [
    defineAction({
      id: 'M42.A01', moduleId: M, name: 'Enroll learner in course',
      description: 'Enroll a contact as a learner in a published course. Retries return the existing enrollment.',
      input: z.strictObject({ contactId: id, courseId: id, expiresAt: iso.optional().describe('ISO-8601 UTC instant'), invoiceId: id.optional() }),
      output: z.object({ enrollment: enrollmentOut, created: z.boolean(), reactivated: z.boolean() }),
      // write: grants access but sends nothing outside the system.
      effects: ['write'],
      async execute(input, ctx) {
        const { r, iso: now } = kit(ctx)
        return tx(ctx, () => {
          const contact = need(r.contacts, input.contactId, 'contactId')
          const course = need(r.courses, input.courseId, 'courseId')
          if (input.invoiceId) need(r.invoices, input.invoiceId, 'invoiceId')
          if (course.status !== 'published') throw invalid('course_not_published', 'Only a published course accepts enrollments.')
          const missing = r.coursePrerequisites.list({ where: { courseId: course.id } })
            .map((p) => p.prerequisiteCourseId)
            .filter((pid) => r.enrollments.find({ contactId: contact.id, courseId: pid })?.status !== 'completed')
          if (missing.length) throw invalid('prerequisites_incomplete', 'The learner has not completed every prerequisite course.', { missing: missing.sort() })
          const existing = r.enrollments.find({ contactId: contact.id, courseId: course.id })
          if (!existing) {
            const e = r.enrollments.insert({ contactId: contact.id, courseId: course.id, status: 'active', invoiceId: input.invoiceId ?? null, enrolledAt: now(), expiresAt: input.expiresAt ?? null, completedAt: null })
            return { enrollment: toEnrollment(e), created: true, reactivated: false }
          }
          if (existing.status === 'active' || existing.status === 'completed') return { enrollment: toEnrollment(existing), created: false, reactivated: false }
          if (existing.status === 'suspended') throw invalid('enrollment_suspended', 'The enrollment is suspended. Resume it instead.')
          const e = r.enrollments.update(existing.id, existing.version, { status: 'active', enrolledAt: now(), expiresAt: input.expiresAt ?? null, invoiceId: input.invoiceId ?? existing.invoiceId })
          return { enrollment: toEnrollment(e), created: true, reactivated: true }
        })
      },
    }),
    defineAction({
      id: 'M42.A02', moduleId: M, name: 'Get enrollment details',
      description: 'Get one enrollment with the learner name, course title, progress and whether it has expired.',
      input: z.strictObject({ enrollmentId: id }),
      output: enrollmentOut.extend({
        learnerName: z.string(), courseTitle: z.string(), effectiveStatus: z.enum([...ENROLLMENT_STATUSES, 'expired']),
        progressPercent: z.number().int(),
      }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r, now } = kit(ctx)
        const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
        const contact = need(r.contacts, e.contactId, 'contactId')
        const course = need(r.courses, e.courseId, 'courseId')
        const expired = (e.status === 'active' || e.status === 'completed') && isExpired(e.expiresAt, now())
        return {
          ...toEnrollment(e), learnerName: `${contact.firstName} ${contact.lastName}`, courseTitle: course.title,
          effectiveStatus: expired ? ('expired' as const) : e.status, progressPercent: progressOf(r, e).percent,
        }
      },
    }),
    defineAction({
      id: 'M42.A03', moduleId: M, name: 'Search enrollments',
      description: 'Search enrollments by learner contact, course and status, returning summaries.',
      input: z.strictObject({ contactId: id.optional(), courseId: id.optional(), status: z.enum(ENROLLMENT_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), contactId: z.string(), courseId: z.string(), status: z.enum(ENROLLMENT_STATUSES), expiresAt: z.string().nullable() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.contactId) { where.push('t.contact_id = ?'); params.push(input.contactId) }
        if (input.courseId) { where.push('t.course_id = ?'); params.push(input.courseId) }
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.contact_id AS contactId, t.course_id AS courseId, t.status AS status, t.expires_at AS expiresAt',
          from: 'enrollments t', where, params, order: 't.enrolled_at, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M42.A04', moduleId: M, name: 'Set enrollment expiry',
      description: 'Set or clear the date when an enrollment stops giving access.',
      input: z.strictObject({ enrollmentId: id, expiresAt: iso.nullable().describe('ISO-8601 UTC instant, or null to clear'), expectedVersion: ver }),
      output: enrollmentOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          checkVersion(e, input.expectedVersion)
          if (e.status === 'revoked') throw invalid('enrollment_revoked', 'A revoked enrollment cannot change expiry.')
          return toEnrollment(patch(r.enrollments, e, input.expectedVersion, { expiresAt: input.expiresAt }))
        })
      },
    }),
    defineAction({
      id: 'M42.A05', moduleId: M, name: 'Suspend enrollment',
      description: 'Suspend an active enrollment so the learner loses access until it is resumed.',
      input: z.strictObject({ enrollmentId: id, expectedVersion: ver }),
      output: enrollmentOut,
      // destructive: it cuts the learner's access.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          checkVersion(e, input.expectedVersion)
          if (e.status === 'suspended') return toEnrollment(e)
          if (e.status !== 'active') throw invalid('suspend_requires_active', 'Only an active enrollment can be suspended.', { status: e.status })
          return toEnrollment(patch(r.enrollments, e, input.expectedVersion, { status: 'suspended' }))
        })
      },
    }),
    defineAction({
      id: 'M42.A06', moduleId: M, name: 'Resume enrollment',
      description: 'Resume a suspended enrollment and restore learner access.',
      input: z.strictObject({ enrollmentId: id, expectedVersion: ver }),
      output: enrollmentOut,
      // write: restores access, reversible.
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          checkVersion(e, input.expectedVersion)
          if (e.status !== 'suspended') throw invalid('resume_requires_suspended', 'Only a suspended enrollment can be resumed.', { status: e.status })
          return toEnrollment(patch(r.enrollments, e, input.expectedVersion, { status: 'active' }))
        })
      },
    }),
    defineAction({
      id: 'M42.A07', moduleId: M, name: 'Revoke enrollment',
      description: 'Revoke an enrollment permanently. Recorded completions and certificates are kept.',
      input: z.strictObject({ enrollmentId: id, expectedVersion: ver }),
      output: enrollmentOut,
      // destructive: ends the learner's access to the course.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          checkVersion(e, input.expectedVersion)
          if (e.status === 'revoked') return toEnrollment(e)
          return toEnrollment(patch(r.enrollments, e, input.expectedVersion, { status: 'revoked' }))
        })
      },
    }),
    defineAction({
      id: 'M42.A08', moduleId: M, name: 'Record lesson completion',
      description: 'Record a lesson as completed on an enrollment. Completes the enrollment at 100 percent.',
      input: z.strictObject({ enrollmentId: id, lessonId: id }),
      output: z.object({ alreadyCompleted: z.boolean(), progressPercent: z.number().int(), enrollmentStatus: z.enum(ENROLLMENT_STATUSES) }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r, now, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          const l = need(r.lessons, input.lessonId, 'lessonId')
          if (l.courseId !== e.courseId) throw invalid('lesson_not_in_course', 'The lesson belongs to another course.')
          if (r.lessonCompletions.find({ enrollmentId: e.id, lessonId: l.id })) {
            return { alreadyCompleted: true, progressPercent: progressOf(r, e).percent, enrollmentStatus: e.status }
          }
          if (e.status !== 'active') throw invalid('enrollment_not_active', 'Only an active enrollment can record progress.', { status: e.status })
          if (isExpired(e.expiresAt, now())) throw invalid('enrollment_expired', 'The enrollment has expired.')
          if (l.status !== 'published') throw invalid('lesson_not_published', 'The lesson is not published.')
          if (!isLessonReleased(l, e.enrolledAt, now())) throw invalid('lesson_not_released', 'The lesson is not released yet.')
          r.lessonCompletions.insert({ enrollmentId: e.id, lessonId: l.id, completedAt: nowIso() })
          const percent = progressOf(r, e).percent
          const status = percent === 100 ? patch(r.enrollments, e, undefined, { status: 'completed', completedAt: nowIso() }).status : e.status
          return { alreadyCompleted: false, progressPercent: percent, enrollmentStatus: status }
        })
      },
    }),
    defineAction({
      id: 'M42.A09', moduleId: M, name: 'Get learner progress',
      description: 'Get a learner progress on an enrollment: percent, lessons done, total and the next lesson.',
      input: z.strictObject({ enrollmentId: id }),
      output: z.object({ enrollmentId: z.string(), percent: z.number().int(), completed: z.number().int(), total: z.number().int(), nextLessonId: z.string().nullable() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
        return { enrollmentId: e.id, ...progressOf(r, e) }
      },
    }),
    defineAction({
      id: 'M42.A10', moduleId: M, name: 'Issue course completion certificate',
      description: 'Issue a completion certificate for a completed enrollment. Retries return the same certificate.',
      input: z.strictObject({ enrollmentId: id }),
      output: z.object({ certificate: z.object({ id: z.string(), serial: z.string(), issuedAt: z.string() }), issued: z.boolean() }),
      // external: the certificate is a learner-facing document.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso: now } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.enrollments, input.enrollmentId, 'enrollmentId')
          const existing = r.certificates.find({ enrollmentId: e.id })
          if (existing) return { certificate: { id: existing.id, serial: existing.serial, issuedAt: existing.issuedAt }, issued: false }
          if (e.status !== 'completed') throw invalid('progress_incomplete', 'The enrollment must be completed first.', { status: e.status })
          const c = r.certificates.insert({ enrollmentId: e.id, serial: certificateSerial(r.certificates.count() + 1), issuedAt: now() })
          return { certificate: { id: c.id, serial: c.serial, issuedAt: c.issuedAt }, issued: true }
        })
      },
    }),
  ],
})

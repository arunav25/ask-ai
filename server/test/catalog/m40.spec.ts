import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M40 courses', () => {
  it('M40.A01 creates a draft course that an independent read finds', async () => {
    const c = await h.ok('M40.A01', { title: 'New course', instructorUserId: 'u-mgr-fay' })
    expect(c).toMatchObject({ status: 'draft', version: 1, instructorUserId: 'u-mgr-fay' })
    expect(h.repos().courses.get(c.id)?.title).toBe('New course')
    expect((await h.ok('M40.A02', { courseId: c.id })).sections).toEqual([])
  })
  it('M40.A01 rejects bad input, unknown and inactive instructors', async () => {
    await h.invalid('M40.A01', { title: '' }, 'title')
    await h.invalid('M40.A01', { title: 'x', extra: 1 }, '')
    await h.reason('M40.A01', { title: 'x', instructorUserId: 'nope' }, 'not_found')
    await h.reason('M40.A01', { title: 'x', instructorUserId: 'u-rep-dev' }, 'invalid_state')
  })

  it('M40.A02 returns sections, prerequisites and lesson counts', async () => {
    const c = await h.ok('M40.A02', { courseId: 'course-onboarding' })
    expect(c.sections.map((s: { id: string }) => s.id)).toEqual(['sec-onb-1', 'sec-onb-2'])
    expect(c.lessonCount).toEqual({ total: 4, published: 3 })
    expect((await h.ok('M40.A02', { courseId: 'course-advanced' })).prerequisiteCourseIds).toEqual(['course-onboarding'])
  })
  it('M40.A02 rejects missing ids and unknown courses', async () => {
    await h.invalid('M40.A02', {}, 'courseId')
    await h.reason('M40.A02', { courseId: 'nope' }, 'not_found')
  })

  it('M40.A03 searches by status and text, and an empty result is not an error', async () => {
    expect((await h.ok('M40.A03', { status: 'published' })).items.map((i: { id: string }) => i.id)).toEqual(['course-onboarding'])
    const r = await h.ok('M40.A03', { query: 'automation' })
    expect(r.items).toMatchObject([{ id: 'course-advanced', lessonCount: 1 }])
    expect(await h.ok('M40.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M40.A03', { query: '%' })).total).toBe(0)
    expect((await h.ok('M40.A03', {})).total).toBe(3)
  })
  it('M40.A03 validates paging', async () => {
    await h.invalid('M40.A03', { limit: 0 }, 'limit')
    await h.invalid('M40.A03', { status: 'bogus' }, 'status')
  })

  it('M40.A04 updates a course and bumps the version', async () => {
    const c = await h.ok('M40.A04', { courseId: 'course-advanced', title: 'Advanced 2', expectedVersion: 1 })
    expect(c).toMatchObject({ title: 'Advanced 2', version: 2 })
    expect(h.repos().courses.get('course-advanced')?.title).toBe('Advanced 2')
  })
  it('M40.A04 rejects empty updates, stale versions, archived and unknown courses', async () => {
    await h.invalid('M40.A04', { courseId: 'course-advanced' }, 'title')
    await h.reason('M40.A04', { courseId: 'course-advanced', title: 'x', expectedVersion: 9 }, 'version_conflict')
    await h.reason('M40.A04', { courseId: 'course-legacy', title: 'x' }, 'invalid_state')
    await h.reason('M40.A04', { courseId: 'nope', title: 'x' }, 'not_found')
  })

  it('M40.A05 appends a section after the last one', async () => {
    const r = await h.ok('M40.A05', { courseId: 'course-onboarding', title: 'Advanced topics' })
    expect(r.section.position).toBe(3)
    expect(r.courseVersion).toBe(2)
    expect((await h.ok('M40.A02', { courseId: 'course-onboarding' })).sections).toHaveLength(3)
  })
  it('M40.A05 rejects blank titles, stale versions and unknown courses', async () => {
    await h.invalid('M40.A05', { courseId: 'course-onboarding', title: ' ' }, 'title')
    await h.reason('M40.A05', { courseId: 'course-onboarding', title: 'x', expectedVersion: 5 }, 'version_conflict')
    await h.reason('M40.A05', { courseId: 'nope', title: 'x' }, 'not_found')
  })

  it('M40.A06 reorders sections', async () => {
    const r = await h.ok('M40.A06', { courseId: 'course-onboarding', sectionIds: ['sec-onb-2', 'sec-onb-1'] })
    expect(r.sections.map((s: { id: string }) => s.id)).toEqual(['sec-onb-2', 'sec-onb-1'])
    expect(h.repos().courseSections.get('sec-onb-2')?.position).toBe(1)
  })
  it('M40.A06 requires a full permutation', async () => {
    await h.reason('M40.A06', { courseId: 'course-onboarding', sectionIds: ['sec-onb-1'] }, 'invalid_state')
    await h.reason('M40.A06', { courseId: 'course-onboarding', sectionIds: ['sec-onb-1', 'sec-onb-1'] }, 'invalid_state')
    await h.reason('M40.A06', { courseId: 'course-onboarding', sectionIds: ['sec-onb-1', 'sec-adv-1'] }, 'invalid_state')
    await h.invalid('M40.A06', { courseId: 'course-onboarding', sectionIds: [] }, 'sectionIds')
    await h.reason('M40.A06', { courseId: 'nope', sectionIds: ['a'] }, 'not_found')
  })

  it('M40.A07 assigns an active instructor', async () => {
    const c = await h.ok('M40.A07', { courseId: 'course-legacy', instructorUserId: 'u-rep-ana' })
    expect(c.instructorUserId).toBe('u-rep-ana')
    expect(h.repos().courses.get('course-legacy')?.instructorUserId).toBe('u-rep-ana')
  })
  it('M40.A07 rejects inactive and unknown users and stale versions', async () => {
    await h.reason('M40.A07', { courseId: 'course-legacy', instructorUserId: 'u-rep-dev' }, 'invalid_state')
    await h.reason('M40.A07', { courseId: 'course-legacy', instructorUserId: 'nope' }, 'not_found')
    await h.reason('M40.A07', { courseId: 'course-legacy', instructorUserId: 'u-rep-ana', expectedVersion: 3 }, 'version_conflict')
    await h.invalid('M40.A07', { courseId: 'course-legacy' }, 'instructorUserId')
  })

  it('M40.A08 replaces the prerequisite set', async () => {
    const r = await h.ok('M40.A08', { courseId: 'course-advanced', prerequisiteCourseIds: [] })
    expect(r.prerequisiteCourseIds).toEqual([])
    expect((await h.ok('M40.A02', { courseId: 'course-advanced' })).prerequisiteCourseIds).toEqual([])
    await h.ok('M40.A08', { courseId: 'course-advanced', prerequisiteCourseIds: ['course-onboarding', 'course-onboarding'] })
    expect(h.repos().coursePrerequisites.count({ courseId: 'course-advanced' })).toBe(1)
  })
  it('M40.A08 rejects cycles, self reference, archived and unknown prerequisites', async () => {
    await h.reason('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: ['course-advanced'] }, 'invalid_state')
    await h.reason('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: ['course-onboarding'] }, 'invalid_state')
    await h.reason('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: ['course-legacy'] }, 'invalid_state')
    await h.reason('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: ['nope'] }, 'not_found')
    await h.invalid('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: 'x' }, 'prerequisiteCourseIds')
    expect(h.repos().coursePrerequisites.count({ courseId: 'course-onboarding' })).toBe(0)
  })

  it('M40.A09 publishes a course that has a section and a published lesson', async () => {
    await h.reason('M40.A09', { courseId: 'course-advanced' }, 'invalid_state')
    await h.ok('M41.A09', { lessonId: 'les-adv-1' })
    const c = await h.ok('M40.A09', { courseId: 'course-advanced' })
    expect(c).toMatchObject({ status: 'published', publishedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.repos().courses.get('course-advanced')?.status).toBe('published')
    expect((await h.ok('M40.A09', { courseId: 'course-advanced' })).version).toBe(c.version)
  })
  it('M40.A09 rejects archived, empty and unknown courses', async () => {
    await h.reason('M40.A09', { courseId: 'course-legacy' }, 'invalid_state')
    const empty = await h.ok('M40.A01', { title: 'Empty' })
    await h.reason('M40.A09', { courseId: empty.id }, 'invalid_state')
    await h.reason('M40.A09', { courseId: 'nope' }, 'not_found')
    await h.reason('M40.A09', { courseId: 'course-advanced', expectedVersion: 7 }, 'version_conflict')
  })

  it('M40.A10 archives a course and reports active enrollments', async () => {
    const c = await h.ok('M40.A10', { courseId: 'course-onboarding' })
    expect(c).toMatchObject({ status: 'archived', activeEnrollments: 3 })
    expect(h.repos().enrollments.count({ courseId: 'course-onboarding', status: 'active' })).toBe(3)
    await h.reason('M40.A04', { courseId: 'course-onboarding', title: 'x' }, 'invalid_state')
    await h.reason('M42.A01', { contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding' }, 'invalid_state')
  })
  it('M40.A10 rejects unknown ids and stale versions', async () => {
    await h.reason('M40.A10', { courseId: 'nope' }, 'not_found')
    await h.reason('M40.A10', { courseId: 'course-onboarding', expectedVersion: 4 }, 'version_conflict')
    await h.invalid('M40.A10', {}, 'courseId')
  })
})

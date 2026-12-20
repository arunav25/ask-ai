import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M41 lessons', () => {
  it('M41.A01 creates a draft lesson at the end of the section', async () => {
    const l = await h.ok('M41.A01', { courseId: 'course-onboarding', sectionId: 'sec-onb-1', title: 'Extra' })
    expect(l).toMatchObject({ status: 'draft', position: 3, sectionId: 'sec-onb-1', release: { mode: 'immediate' } })
    expect(h.repos().lessons.get(l.id)?.title).toBe('Extra')
  })
  it('M41.A01 rejects bad input, foreign sections, unknown ids and archived courses', async () => {
    await h.invalid('M41.A01', { courseId: 'course-onboarding', sectionId: 'sec-onb-1', title: '' }, 'title')
    await h.reason('M41.A01', { courseId: 'course-onboarding', sectionId: 'sec-adv-1', title: 'x' }, 'invalid_state')
    await h.reason('M41.A01', { courseId: 'course-onboarding', sectionId: 'nope', title: 'x' }, 'not_found')
    await h.reason('M41.A01', { courseId: 'nope', sectionId: 'sec-onb-1', title: 'x' }, 'not_found')
    await h.reason('M41.A01', { courseId: 'course-legacy', sectionId: 'sec-leg-1', title: 'x' }, 'invalid_state')
  })

  it('M41.A02 returns the full lesson with release and completion rules', async () => {
    const l = await h.ok('M41.A02', { lessonId: 'les-onb-3' })
    expect(l).toMatchObject({ completion: { kind: 'quiz', threshold: 80 }, release: { mode: 'fixed_date', releaseAt: rel(-20) }, content: 'First automation quiz: lesson body.' })
  })
  it('M41.A02 rejects a missing or unknown id', async () => {
    await h.invalid('M41.A02', {}, 'lessonId')
    await h.reason('M41.A02', { lessonId: 'nope' }, 'not_found')
  })

  it('M41.A03 searches lessons without returning content', async () => {
    const all = await h.ok('M41.A03', { courseId: 'course-onboarding' })
    expect(all.total).toBe(4)
    expect(all.items[0]).not.toHaveProperty('content')
    expect((await h.ok('M41.A03', { courseId: 'course-onboarding', status: 'draft' })).items.map((i: { id: string }) => i.id)).toEqual(['les-onb-4'])
    expect(await h.ok('M41.A03', { query: 'zzz' })).toMatchObject({ items: [], total: 0 })
    expect(await h.ok('M41.A03', { courseId: 'nope' })).toMatchObject({ items: [], total: 0 })
  })
  it('M41.A03 validates paging and enums', async () => {
    await h.invalid('M41.A03', { limit: 51 }, 'limit')
    await h.invalid('M41.A03', { status: 'x' }, 'status')
  })

  it('M41.A04 updates the content', async () => {
    const l = await h.ok('M41.A04', { lessonId: 'les-onb-2', content: 'New body', expectedVersion: 1 })
    expect(l).toMatchObject({ content: 'New body', version: 2 })
    expect(h.repos().lessons.get('les-onb-2')?.content).toBe('New body')
  })
  it('M41.A04 rejects empty updates, stale versions and unknown lessons', async () => {
    await h.invalid('M41.A04', { lessonId: 'les-onb-2' }, 'title')
    await h.reason('M41.A04', { lessonId: 'les-onb-2', title: 'x', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M41.A04', { lessonId: 'nope', title: 'x' }, 'not_found')
  })

  it('M41.A05 stores the media reference', async () => {
    await h.ok('M41.A05', { lessonId: 'les-onb-1', mediaAssetId: 'asset-42' })
    expect(h.repos().lessons.get('les-onb-1')?.mediaAssetId).toBe('asset-42')
  })
  it('M41.A05 rejects a blank reference, stale versions and unknown lessons', async () => {
    await h.invalid('M41.A05', { lessonId: 'les-onb-1', mediaAssetId: '' }, 'mediaAssetId')
    await h.reason('M41.A05', { lessonId: 'les-onb-1', mediaAssetId: 'a', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M41.A05', { lessonId: 'nope', mediaAssetId: 'a' }, 'not_found')
  })

  it('M41.A06 moves a lesson to another section of the same course', async () => {
    const l = await h.ok('M41.A06', { lessonId: 'les-onb-4', sectionId: 'sec-onb-1' })
    expect(l).toMatchObject({ sectionId: 'sec-onb-1', position: 3 })
    expect(h.repos().lessons.get('les-onb-4')?.sectionId).toBe('sec-onb-1')
    expect((await h.ok('M41.A06', { lessonId: 'les-onb-4', sectionId: 'sec-onb-2', position: 1 })).position).toBe(1)
  })
  it('M41.A06 rejects other courses sections and unknown ids', async () => {
    await h.reason('M41.A06', { lessonId: 'les-onb-4', sectionId: 'sec-adv-1' }, 'invalid_state')
    await h.reason('M41.A06', { lessonId: 'les-onb-4', sectionId: 'nope' }, 'not_found')
    await h.invalid('M41.A06', { lessonId: 'les-onb-4', sectionId: 'sec-onb-1', position: 0 }, 'position')
    await h.reason('M41.A06', { lessonId: 'les-onb-4', sectionId: 'sec-onb-1', expectedVersion: 8 }, 'version_conflict')
  })

  it('M41.A07 sets each release mode and clears the unused fields', async () => {
    const a = await h.ok('M41.A07', { lessonId: 'les-onb-1', mode: 'days_after_enrollment', offsetDays: 3 })
    expect(a.release).toEqual({ mode: 'days_after_enrollment', releaseAt: null, offsetDays: 3 })
    const b = await h.ok('M41.A07', { lessonId: 'les-onb-1', mode: 'fixed_date', releaseAt: rel(5) })
    expect(b.release).toEqual({ mode: 'fixed_date', releaseAt: rel(5), offsetDays: null })
    await h.ok('M41.A07', { lessonId: 'les-onb-1', mode: 'immediate', releaseAt: rel(5) })
    expect(h.repos().lessons.get('les-onb-1')).toMatchObject({ releaseMode: 'immediate', releaseAt: null })
  })
  it('M41.A07 requires the fields each mode needs', async () => {
    await h.invalid('M41.A07', { lessonId: 'les-onb-1', mode: 'fixed_date' }, 'releaseAt')
    await h.invalid('M41.A07', { lessonId: 'les-onb-1', mode: 'days_after_enrollment' }, 'offsetDays')
    await h.invalid('M41.A07', { lessonId: 'les-onb-1', mode: 'days_after_enrollment', offsetDays: -1 }, 'offsetDays')
    await h.invalid('M41.A07', { lessonId: 'les-onb-1', mode: 'fixed_date', releaseAt: 'tomorrow' }, 'releaseAt')
    await h.reason('M41.A07', { lessonId: 'nope', mode: 'immediate' }, 'not_found')
    await h.reason('M41.A07', { lessonId: 'les-onb-1', mode: 'immediate', expectedVersion: 5 }, 'version_conflict')
  })

  it('M41.A08 sets completion criteria', async () => {
    const l = await h.ok('M41.A08', { lessonId: 'les-onb-2', kind: 'quiz', threshold: 70 })
    expect(l.completion).toEqual({ kind: 'quiz', threshold: 70 })
    await h.ok('M41.A08', { lessonId: 'les-onb-2', kind: 'view', threshold: 70 })
    expect(h.repos().lessons.get('les-onb-2')).toMatchObject({ completionKind: 'view', completionThreshold: null })
  })
  it('M41.A08 requires a quiz threshold in range', async () => {
    await h.invalid('M41.A08', { lessonId: 'les-onb-2', kind: 'quiz' }, 'threshold')
    await h.invalid('M41.A08', { lessonId: 'les-onb-2', kind: 'quiz', threshold: 101 }, 'threshold')
    await h.reason('M41.A08', { lessonId: 'nope', kind: 'manual' }, 'not_found')
    await h.reason('M41.A08', { lessonId: 'les-onb-2', kind: 'manual', expectedVersion: 4 }, 'version_conflict')
  })

  it('M41.A09 publishes a draft lesson and is idempotent', async () => {
    const l = await h.ok('M41.A09', { lessonId: 'les-onb-4' })
    expect(l.status).toBe('published')
    expect(h.repos().lessons.get('les-onb-4')?.status).toBe('published')
    expect((await h.ok('M41.A09', { lessonId: 'les-onb-4' })).version).toBe(l.version)
    expect((await h.ok('M40.A02', { courseId: 'course-onboarding' })).lessonCount.published).toBe(4)
  })
  it('M41.A09 rejects archived courses, stale versions and unknown lessons', async () => {
    await h.ok('M40.A10', { courseId: 'course-advanced' })
    await h.reason('M41.A09', { lessonId: 'les-adv-1' }, 'invalid_state')
    await h.reason('M41.A09', { lessonId: 'nope' }, 'not_found')
    await h.reason('M41.A09', { lessonId: 'les-onb-4', expectedVersion: 3 }, 'version_conflict')
  })

  it('M41.A10 returns a lesson to draft and keeps completions', async () => {
    const before = h.repos().lessonCompletions.count({ lessonId: 'les-onb-2' })
    const l = await h.ok('M41.A10', { lessonId: 'les-onb-2' })
    expect(l.status).toBe('draft')
    expect(h.repos().lessons.get('les-onb-2')?.status).toBe('draft')
    expect(h.repos().lessonCompletions.count({ lessonId: 'les-onb-2' })).toBe(before)
    expect((await h.ok('M42.A09', { enrollmentId: 'enr-chen' })).total).toBe(2)
  })
  it('M41.A10 rejects unknown lessons and stale versions', async () => {
    await h.reason('M41.A10', { lessonId: 'nope' }, 'not_found')
    await h.reason('M41.A10', { lessonId: 'les-onb-2', expectedVersion: 2 }, 'version_conflict')
    await h.invalid('M41.A10', { lessonId: 'les-onb-2', expectedVersion: 0 }, 'expectedVersion')
  })
})

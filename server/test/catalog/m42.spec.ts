import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M42 enrollments', () => {
  it('M42.A01 enrolls a contact, and a retry returns the same enrollment', async () => {
    const a = await h.ok('M42.A01', { contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding' })
    expect(a).toMatchObject({ created: true, reactivated: false, enrollment: { status: 'active', enrolledAt: rel(0) } })
    const b = await h.ok('M42.A01', { contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding' })
    expect(b).toMatchObject({ created: false })
    expect(b.enrollment.id).toBe(a.enrollment.id)
    expect(h.repos().enrollments.count({ contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding' })).toBe(1)
  })
  it('M42.A01 reactivates a revoked enrollment and refuses a suspended one', async () => {
    const r = await h.ok('M42.A01', { contactId: 'contact-j3-unbooked-1', courseId: 'course-onboarding' })
    expect(r).toMatchObject({ created: true, reactivated: true, enrollment: { id: 'enr-revoked', status: 'active' } })
    await h.reason('M42.A01', { contactId: 'contact-unique-omar', courseId: 'course-onboarding' }, 'invalid_state')
  })
  it('M42.A01 checks prerequisites, publication, foreign keys and input', async () => {
    await h.reason('M42.A01', { contactId: 'contact-sarah-okafor', courseId: 'course-advanced' }, 'invalid_state')
    await h.ok('M41.A09', { lessonId: 'les-adv-1' })
    await h.ok('M40.A09', { courseId: 'course-advanced' })
    const f = await h.fail('M42.A01', { contactId: 'contact-sarah-chen', courseId: 'course-advanced' })
    expect(f.reason).toBe('invalid_state')
    expect((await h.ok('M42.A01', { contactId: 'contact-sarah-okafor', courseId: 'course-advanced' })).created).toBe(true)
    await h.reason('M42.A01', { contactId: 'nope', courseId: 'course-onboarding' }, 'not_found')
    await h.reason('M42.A01', { contactId: 'contact-sarah-chen', courseId: 'nope' }, 'not_found')
    await h.reason('M42.A01', { contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding', invoiceId: 'nope' }, 'not_found')
    await h.invalid('M42.A01', { contactId: '', courseId: 'x' }, 'contactId')
    await h.invalid('M42.A01', { contactId: 'a', courseId: 'x', expiresAt: 'soon' }, 'expiresAt')
  })

  it('M42.A02 joins the contact, course and progress', async () => {
    const e = await h.ok('M42.A02', { enrollmentId: 'enr-chen' })
    expect(e).toMatchObject({ learnerName: 'Sarah Chen', courseTitle: 'Customer Onboarding', progressPercent: 66, effectiveStatus: 'active' })
    expect((await h.ok('M42.A02', { enrollmentId: 'enr-invoice' })).invoiceId).toBe('inv-j6-d15')
  })
  it('M42.A02 reports expiry at the exact instant and not a millisecond before', async () => {
    await h.ok('M42.A04', { enrollmentId: 'enr-chen', expiresAt: rel(0, 1) })
    expect((await h.ok('M42.A02', { enrollmentId: 'enr-chen' })).effectiveStatus).toBe('active')
    await h.ok('M42.A04', { enrollmentId: 'enr-chen', expiresAt: rel(0) })
    expect((await h.ok('M42.A02', { enrollmentId: 'enr-chen' })).effectiveStatus).toBe('expired')
    await h.reason('M42.A02', { enrollmentId: 'nope' }, 'not_found')
    await h.invalid('M42.A02', {}, 'enrollmentId')
  })

  it('M42.A03 filters enrollments and returns an empty page for no match', async () => {
    expect((await h.ok('M42.A03', { courseId: 'course-onboarding' })).total).toBe(6)
    expect((await h.ok('M42.A03', { status: 'suspended' })).items.map((i: { id: string }) => i.id)).toEqual(['enr-omar'])
    expect(await h.ok('M42.A03', { contactId: 'nope' })).toMatchObject({ items: [], total: 0 })
    expect((await h.ok('M42.A03', { courseId: 'course-onboarding', limit: 2, offset: 4 })).items).toHaveLength(2)
  })
  it('M42.A03 validates filters', async () => {
    await h.invalid('M42.A03', { status: 'paused' }, 'status')
    await h.invalid('M42.A03', { offset: -1 }, 'offset')
  })

  it('M42.A04 sets and clears the expiry', async () => {
    expect((await h.ok('M42.A04', { enrollmentId: 'enr-omar', expiresAt: rel(10) })).expiresAt).toBe(rel(10))
    expect(h.repos().enrollments.get('enr-omar')?.expiresAt).toBe(rel(10))
    expect((await h.ok('M42.A04', { enrollmentId: 'enr-omar', expiresAt: null })).expiresAt).toBeNull()
  })
  it('M42.A04 rejects revoked, stale and unknown enrollments', async () => {
    await h.reason('M42.A04', { enrollmentId: 'enr-revoked', expiresAt: null }, 'invalid_state')
    await h.reason('M42.A04', { enrollmentId: 'enr-chen', expiresAt: null, expectedVersion: 4 }, 'version_conflict')
    await h.reason('M42.A04', { enrollmentId: 'nope', expiresAt: null }, 'not_found')
    await h.invalid('M42.A04', { enrollmentId: 'enr-chen' }, 'expiresAt')
  })

  it('M42.A05 suspends an active enrollment and is idempotent', async () => {
    const e = await h.ok('M42.A05', { enrollmentId: 'enr-chen' })
    expect(e.status).toBe('suspended')
    expect(h.repos().enrollments.get('enr-chen')?.status).toBe('suspended')
    expect((await h.ok('M42.A05', { enrollmentId: 'enr-chen' })).version).toBe(e.version)
  })
  it('M42.A05 rejects completed, revoked, stale and unknown enrollments', async () => {
    await h.reason('M42.A05', { enrollmentId: 'enr-okafor' }, 'invalid_state')
    await h.reason('M42.A05', { enrollmentId: 'enr-revoked' }, 'invalid_state')
    await h.reason('M42.A05', { enrollmentId: 'enr-chen', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M42.A05', { enrollmentId: 'nope' }, 'not_found')
  })

  it('M42.A06 resumes a suspended enrollment', async () => {
    expect((await h.ok('M42.A06', { enrollmentId: 'enr-omar' })).status).toBe('active')
    expect(h.repos().enrollments.get('enr-omar')?.status).toBe('active')
  })
  it('M42.A06 only resumes from suspended', async () => {
    await h.reason('M42.A06', { enrollmentId: 'enr-chen' }, 'invalid_state')
    await h.reason('M42.A06', { enrollmentId: 'enr-omar', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M42.A06', { enrollmentId: 'nope' }, 'not_found')
    await h.invalid('M42.A06', { enrollmentId: '' }, 'enrollmentId')
  })

  it('M42.A07 revokes an enrollment and keeps completions and the certificate', async () => {
    const e = await h.ok('M42.A07', { enrollmentId: 'enr-okafor' })
    expect(e.status).toBe('revoked')
    expect(h.repos().lessonCompletions.count({ enrollmentId: 'enr-okafor' })).toBe(3)
    expect(h.repos().certificates.count({ enrollmentId: 'enr-okafor' })).toBe(1)
    expect((await h.ok('M42.A07', { enrollmentId: 'enr-okafor' })).version).toBe(e.version)
  })
  it('M42.A07 rejects stale and unknown enrollments', async () => {
    await h.reason('M42.A07', { enrollmentId: 'enr-chen', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M42.A07', { enrollmentId: 'nope' }, 'not_found')
    await h.invalid('M42.A07', { enrollmentId: 'enr-chen', expectedVersion: 'x' }, 'expectedVersion')
  })

  it('M42.A08 records a completion, completes the enrollment at 100 percent and is idempotent', async () => {
    const a = await h.ok('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' })
    expect(a).toEqual({ alreadyCompleted: false, progressPercent: 100, enrollmentStatus: 'completed' })
    expect(h.repos().enrollments.get('enr-chen')).toMatchObject({ status: 'completed', completedAt: rel(0) })
    expect(h.repos().lessonCompletions.count({ enrollmentId: 'enr-chen' })).toBe(3)
    expect((await h.ok('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' })).alreadyCompleted).toBe(true)
    expect(h.repos().lessonCompletions.count({ enrollmentId: 'enr-chen' })).toBe(3)
  })
  it('M42.A08 enforces lesson and enrollment state', async () => {
    await h.reason('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-4' }, 'invalid_state')
    await h.reason('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-adv-1' }, 'invalid_state')
    await h.reason('M42.A08', { enrollmentId: 'enr-omar', lessonId: 'les-onb-1' }, 'invalid_state')
    await h.ok('M41.A07', { lessonId: 'les-onb-3', mode: 'days_after_enrollment', offsetDays: 31 })
    await h.reason('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' }, 'invalid_state')
    await h.ok('M41.A07', { lessonId: 'les-onb-3', mode: 'days_after_enrollment', offsetDays: 30 })
    expect((await h.ok('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' })).alreadyCompleted).toBe(false)
    await h.ok('M42.A04', { enrollmentId: 'enr-expiring', expiresAt: rel(0) })
    await h.reason('M42.A08', { enrollmentId: 'enr-expiring', lessonId: 'les-onb-1' }, 'invalid_state')
    await h.reason('M42.A08', { enrollmentId: 'nope', lessonId: 'les-onb-1' }, 'not_found')
    await h.reason('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'nope' }, 'not_found')
    await h.invalid('M42.A08', { enrollmentId: 'enr-chen' }, 'lessonId')
  })

  it('M42.A09 reports progress and the next lesson', async () => {
    expect(await h.ok('M42.A09', { enrollmentId: 'enr-chen' })).toEqual({ enrollmentId: 'enr-chen', percent: 66, completed: 2, total: 3, nextLessonId: 'les-onb-3' })
    expect(await h.ok('M42.A09', { enrollmentId: 'enr-omar' })).toMatchObject({ percent: 0, completed: 0, nextLessonId: 'les-onb-1' })
    expect(await h.ok('M42.A09', { enrollmentId: 'enr-okafor' })).toMatchObject({ percent: 100, nextLessonId: null })
  })
  it('M42.A09 rejects unknown enrollments', async () => {
    await h.reason('M42.A09', { enrollmentId: 'nope' }, 'not_found')
    await h.invalid('M42.A09', { enrollmentId: 'a', extra: true }, '')
  })

  it('M42.A10 returns the existing certificate for a completed enrollment', async () => {
    const c = await h.ok('M42.A10', { enrollmentId: 'enr-okafor' })
    expect(c).toMatchObject({ issued: false, certificate: { serial: 'CERT-000001' } })
  })
  it('M42.A10 issues a certificate once, after completion only', async () => {
    await h.reason('M42.A10', { enrollmentId: 'enr-chen' }, 'invalid_state')
    await h.ok('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' })
    const a = await h.ok('M42.A10', { enrollmentId: 'enr-chen' })
    expect(a).toMatchObject({ issued: true, certificate: { serial: 'CERT-000002', issuedAt: rel(0) } })
    expect(h.repos().certificates.count()).toBe(2)
    const b = await h.ok('M42.A10', { enrollmentId: 'enr-chen' })
    expect(b).toMatchObject({ issued: false, certificate: { id: a.certificate.id } })
    await h.reason('M42.A10', { enrollmentId: 'nope' }, 'not_found')
    await h.invalid('M42.A10', {}, 'enrollmentId')
  })
})

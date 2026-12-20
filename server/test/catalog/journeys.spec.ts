import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('M40-M46 cross-module journeys', () => {
  it('M42 enroll, complete every lesson, then certificate, read back through M41 and M42', async () => {
    const { enrollment } = await h.ok('M42.A01', { contactId: 'contact-j3-unbooked-2', courseId: 'course-onboarding' })
    const lessons = await h.ok('M41.A03', { courseId: 'course-onboarding', status: 'published' })
    for (const l of lessons.items) await h.ok('M42.A08', { enrollmentId: enrollment.id, lessonId: l.id })
    expect(await h.ok('M42.A09', { enrollmentId: enrollment.id })).toMatchObject({ percent: 100, completed: 3, nextLessonId: null })
    expect((await h.ok('M42.A02', { enrollmentId: enrollment.id })).status).toBe('completed')
    expect((await h.ok('M42.A10', { enrollmentId: enrollment.id })).certificate.serial).toBe('CERT-000002')
  })

  it('M42 a lesson published later lowers progress, and a prerequisite completion unlocks the next course', async () => {
    await h.ok('M41.A09', { lessonId: 'les-onb-4' })
    expect((await h.ok('M42.A09', { enrollmentId: 'enr-chen' })).percent).toBe(50)
    await h.ok('M41.A09', { lessonId: 'les-adv-1' })
    await h.ok('M40.A09', { courseId: 'course-advanced' })
    expect((await h.ok('M42.A01', { contactId: 'contact-sarah-okafor', courseId: 'course-advanced' })).created).toBe(true)
  })

  it('M44 membership grants, then M40 and M43 targets are checked, then revoked', async () => {
    const who = 'contact-j3-unbooked-2'
    expect((await h.ok('M44.A10', { contactId: who, targetKind: 'community', targetId: 'comm-customers' })).reason).toBe('no_membership')
    await h.ok('M44.A07', { contactId: who, planId: 'plan-gold', invoiceId: 'inv-j6-d16' })
    expect(await h.ok('M44.A10', { contactId: who, targetKind: 'community', targetId: 'comm-customers' })).toMatchObject({ allowed: true })
    expect(await h.ok('M44.A10', { contactId: who, targetKind: 'course', targetId: 'course-onboarding' })).toMatchObject({ allowed: true })
    const ms = h.repos().memberships.find({ contactId: who })!
    expect(ms.invoiceId).toBe('inv-j6-d16')
    await h.ok('M44.A09', { membershipId: ms.id })
    expect((await h.ok('M44.A10', { contactId: who, targetKind: 'community', targetId: 'comm-customers' })).allowed).toBe(false)
    expect((await h.ok('M44.A02', { planId: 'plan-gold' })).entitlements.map((e: { targetTitle: string }) => e.targetTitle).sort()).toEqual(['Customer Hub', 'Customer Onboarding'])
  })

  it('M45 request, send, review, response, publish, summary', async () => {
    const q = await h.ok('M45.A01', { contactId: 'contact-sarah-okafor', channel: 'email' })
    await h.ok('M45.A02', { requestId: q.id })
    const v = await h.ok('M45.A05', { contactId: 'contact-sarah-okafor', rating: 1, text: 'Not good.', requestId: q.id })
    await h.ok('M45.A08', { reviewId: v.id, body: 'We are sorry.' })
    await h.ok('M45.A09', { reviewId: v.id })
    const read = await h.ok('M45.A07', { reviewId: v.id })
    expect(read).toMatchObject({ contactName: 'Sarah Okafor', response: { status: 'published', publishedAt: rel(0) } })
    expect(await h.ok('M45.A10', {})).toMatchObject({ count: 10, distribution: { '1': 2 } })
  })

  it('M46 edit after publish makes the listing stale, republish clears it', async () => {
    await h.ok('M46.A06', { listingId: 'lst-main', phone: '+15550123' })
    expect((await h.ok('M46.A10', { listingId: 'lst-main' })).pendingChanges).toBe(true)
    await h.ok('M46.A09', { listingId: 'lst-main' })
    expect(await h.ok('M46.A10', { listingId: 'lst-main' })).toMatchObject({ pendingChanges: false, lastSyncedAt: rel(0) })
  })

  it('M43 a member who leaves can no longer post, and rejoining restores posting', async () => {
    const who = 'contact-sarah-chen'
    await h.ok('M43.A06', { communityId: 'comm-customers', contactId: who })
    await h.reason('M43.A07', { channelId: 'chan-cust-help', authorContactId: who, body: 'x' }, 'invalid_state')
    await h.ok('M43.A05', { communityId: 'comm-customers', contactId: who })
    expect((await h.ok('M43.A07', { channelId: 'chan-cust-help', authorContactId: who, body: 'back' })).status).toBe('visible')
  })
})

describe('M40-M46 workspace scoping and concurrency', () => {
  it('M40 reads in another workspace see nothing, and writes cannot reference foreign rows', async () => {
    const reads: Array<[string, Record<string, string>]> = [
      ['M40.A02', { courseId: 'course-onboarding' }], ['M41.A02', { lessonId: 'les-onb-1' }], ['M42.A02', { enrollmentId: 'enr-chen' }],
      ['M43.A02', { communityId: 'comm-customers' }], ['M44.A02', { planId: 'plan-gold' }], ['M45.A07', { reviewId: 'rev-1' }], ['M46.A02', { listingId: 'lst-main' }],
    ]
    for (const [id, input] of reads) {
      const f = await h.fail(id, input, 'other')
      expect([id, f.reason]).toEqual([id, 'not_found'])
    }
    expect((await h.ok('M40.A03', {}, 'other')).items).toEqual([])
    const before = h.hash()
    const f = await h.fail('M42.A01', { contactId: 'contact-sarah-chen', courseId: 'course-onboarding' }, 'other')
    expect(f.reason).toBe('not_found')
    expect(h.hash()).toBe(before)
  })

  it('M40 of two writers holding the same version, only one wins', async () => {
    const results = await Promise.allSettled([
      h.ok('M40.A04', { courseId: 'course-advanced', title: 'First', expectedVersion: 1 }),
      h.ok('M40.A04', { courseId: 'course-advanced', title: 'Second', expectedVersion: 1 }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    await h.reason('M40.A04', { courseId: 'course-advanced', title: 'Late', expectedVersion: 1 }, 'version_conflict')
    expect(h.repos().courses.getOrThrow('course-advanced').version).toBe(2)
  })

  it('M40 failed actions leave state unchanged', async () => {
    const before = h.hash()
    await h.fail('M40.A08', { courseId: 'course-onboarding', prerequisiteCourseIds: ['course-advanced'] })
    await h.fail('M43.A10', { postId: 'post-1' })
    await h.fail('M44.A05', { planId: 'plan-basic', targetKind: 'course', targetId: 'nope' })
    await h.fail('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-4' })
    expect(h.hash()).toBe(before)
  })
})

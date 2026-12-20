import type { BaseRow } from './types.js'

// ---- Enums ----
export const COURSE_STATUSES = ['draft', 'published', 'archived'] as const
export const LESSON_STATUSES = ['draft', 'published'] as const
export const RELEASE_MODES = ['immediate', 'fixed_date', 'days_after_enrollment'] as const
export const COMPLETION_KINDS = ['manual', 'view', 'quiz'] as const
export const ENROLLMENT_STATUSES = ['active', 'suspended', 'revoked', 'completed'] as const
export const COMMUNITY_MEMBER_STATUSES = ['active', 'left'] as const
export const MEMBER_ROLES = ['member', 'moderator'] as const
export const POST_STATUSES = ['visible', 'removed'] as const
export const ENTITLEMENT_KINDS = ['course', 'community'] as const
export const PLAN_STATUSES = ['active', 'archived'] as const
/** 'expired' is derived from expiresAt, never stored. */
export const MEMBERSHIP_STATUSES = ['active', 'revoked'] as const
export const REVIEW_REQUEST_STATUSES = ['draft', 'sent', 'cancelled'] as const
export const REQUEST_CHANNELS = ['email', 'sms'] as const
export const RESPONSE_STATUSES = ['draft', 'published'] as const
export const SYNC_STATUSES = ['not_published', 'synced', 'out_of_date', 'failed'] as const
export const MAX_PINNED_PER_CHANNEL = 3

export type CourseStatus = (typeof COURSE_STATUSES)[number]
export type LessonStatus = (typeof LESSON_STATUSES)[number]
export type ReleaseMode = (typeof RELEASE_MODES)[number]
export type CompletionKind = (typeof COMPLETION_KINDS)[number]
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number]
export type CommunityMemberStatus = (typeof COMMUNITY_MEMBER_STATUSES)[number]
export type MemberRole = (typeof MEMBER_ROLES)[number]
export type PostStatus = (typeof POST_STATUSES)[number]
export type EntitlementKind = (typeof ENTITLEMENT_KINDS)[number]
export type PlanStatus = (typeof PLAN_STATUSES)[number]
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number]
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number]
export type RequestChannel = (typeof REQUEST_CHANNELS)[number]
export type ResponseStatus = (typeof RESPONSE_STATUSES)[number]
export type SyncStatus = (typeof SYNC_STATUSES)[number]

// ---- Rows ----
export interface Course extends BaseRow { title: string; description: string; status: CourseStatus; instructorUserId: string | null; publishedAt: string | null }
export interface CourseSection extends BaseRow { courseId: string; title: string; position: number }
export interface CoursePrerequisite extends BaseRow { courseId: string; prerequisiteCourseId: string }
export interface Lesson extends BaseRow {
  courseId: string; sectionId: string; title: string; content: string; position: number; status: LessonStatus
  releaseMode: ReleaseMode; releaseAt: string | null; releaseOffsetDays: number | null
  completionKind: CompletionKind; completionThreshold: number | null; mediaAssetId: string | null
}
export interface Enrollment extends BaseRow {
  contactId: string; courseId: string; status: EnrollmentStatus; invoiceId: string | null
  enrolledAt: string; expiresAt: string | null; completedAt: string | null
}
export interface LessonCompletion extends BaseRow { enrollmentId: string; lessonId: string; completedAt: string }
export interface Certificate extends BaseRow { enrollmentId: string; serial: string; issuedAt: string }
export interface Community extends BaseRow { name: string; description: string; guidelines: string }
export interface CommunityChannel extends BaseRow { communityId: string; name: string }
export interface CommunityMember extends BaseRow { communityId: string; contactId: string; role: MemberRole; status: CommunityMemberStatus; joinedAt: string; leftAt: string | null }
export interface CommunityPost extends BaseRow {
  communityId: string; channelId: string; authorContactId: string; parentPostId: string | null; body: string
  pinned: boolean; reported: boolean; reportReason: string | null; status: PostStatus; removedAt: string | null
}
export interface MembershipPlan extends BaseRow { name: string; description: string; status: PlanStatus; durationDays: number | null }
export interface PlanEntitlement extends BaseRow { planId: string; targetKind: EntitlementKind; targetId: string }
export interface Membership extends BaseRow {
  contactId: string; planId: string; invoiceId: string | null; status: MembershipStatus
  startsAt: string; expiresAt: string | null; revokedAt: string | null
}
export interface ReviewRequest extends BaseRow { contactId: string; channel: RequestChannel; status: ReviewRequestStatus; message: string; sentAt: string | null }
export interface Review extends BaseRow { contactId: string; reviewRequestId: string | null; rating: number; text: string; source: string; reviewedAt: string }
export interface ReviewResponse extends BaseRow { reviewId: string; body: string; status: ResponseStatus; publishedAt: string | null }
export interface Listing extends BaseRow {
  name: string; address: string | null; phone: string | null; hoursJson: string; categoriesJson: string
  syncStatus: SyncStatus; lastSyncedAt: string | null; directoryRef: string | null
}

// ---- Pure rules ----

/** True when adding `courseId -> newPrereqs` closes a loop (or points at itself). */
export function wouldCreateCycle(edges: ReadonlyArray<readonly [course: string, prereq: string]>, courseId: string, newPrereqs: readonly string[]): boolean {
  const next = new Map<string, string[]>()
  for (const [c, p] of edges) {
    if (c === courseId) continue // being replaced
    next.set(c, [...(next.get(c) ?? []), p])
  }
  const seen = new Set<string>()
  const stack = [...newPrereqs]
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === courseId) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    stack.push(...(next.get(cur) ?? []))
  }
  return false
}

/** Integer 0-100 over published lessons. 0 when there are none. */
export function progressPercent(publishedLessonIds: readonly string[], completed: ReadonlySet<string>): number {
  if (publishedLessonIds.length === 0) return 0
  const done = publishedLessonIds.filter((id) => completed.has(id)).length
  return Math.floor((done * 100) / publishedLessonIds.length)
}

/** Half-open: the expiry instant itself is expired. */
export function isExpired(expiresAt: string | null, now: Date): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= now.getTime()
}

export function isLessonReleased(l: Pick<Lesson, 'releaseMode' | 'releaseAt' | 'releaseOffsetDays'>, enrolledAt: string, now: Date): boolean {
  if (l.releaseMode === 'immediate') return true
  if (l.releaseMode === 'fixed_date') return l.releaseAt !== null && Date.parse(l.releaseAt) <= now.getTime()
  return l.releaseOffsetDays !== null && Date.parse(enrolledAt) + l.releaseOffsetDays * 86_400_000 <= now.getTime()
}

export const certificateSerial = (seq: number): string => `CERT-${String(seq).padStart(6, '0')}`

export type AccessReason = 'ok' | 'no_membership' | 'revoked' | 'expired' | 'no_entitlement'
export interface AccessMembership {
  id: string
  status: MembershipStatus
  expiresAt: string | null
  entitlements: ReadonlyArray<{ kind: EntitlementKind; targetId: string }>
}
/** Precedence: ok, expired, revoked, no_entitlement, no_membership. Fails closed. */
export function evaluateAccess(ms: readonly AccessMembership[], kind: EntitlementKind, targetId: string, now: Date): { allowed: boolean; reason: AccessReason; membershipId?: string } {
  if (ms.length === 0) return { allowed: false, reason: 'no_membership' }
  const matching = ms.filter((m) => m.entitlements.some((e) => e.kind === kind && e.targetId === targetId))
  const ok = matching.find((m) => m.status === 'active' && !isExpired(m.expiresAt, now))
  if (ok) return { allowed: true, reason: 'ok', membershipId: ok.id }
  if (matching.some((m) => m.status === 'active' && isExpired(m.expiresAt, now))) return { allowed: false, reason: 'expired' }
  if (matching.some((m) => m.status === 'revoked')) return { allowed: false, reason: 'revoked' }
  return { allowed: false, reason: 'no_entitlement' }
}

export interface RatingSummary { count: number; average: number | null; distribution: Record<'1' | '2' | '3' | '4' | '5', number> }
export function ratingSummary(ratings: readonly number[]): RatingSummary {
  const distribution = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 }
  for (const r of ratings) distribution[String(r) as keyof typeof distribution]++
  const average = ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100 : null
  return { count: ratings.length, average, distribution }
}

export function listingMissing(l: Pick<Listing, 'name' | 'address' | 'phone'>): Array<'name' | 'address' | 'phone'> {
  const out: Array<'name' | 'address' | 'phone'> = []
  if (!l.name.trim()) out.push('name')
  if (!l.address?.trim()) out.push('address')
  if (!l.phone?.trim()) out.push('phone')
  return out
}

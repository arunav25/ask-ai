import type * as G from '../../domain/batchG.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'

const SPECS = {
  courses: { table: 'courses', columns: ['title', 'description', 'status', 'instructorUserId', 'publishedAt'] },
  courseSections: { table: 'course_sections', columns: ['courseId', 'title', 'position'] },
  coursePrerequisites: { table: 'course_prerequisites', columns: ['courseId', 'prerequisiteCourseId'] },
  lessons: {
    table: 'lessons',
    columns: ['courseId', 'sectionId', 'title', 'content', 'position', 'status', 'releaseMode', 'releaseAt', 'releaseOffsetDays', 'completionKind', 'completionThreshold', 'mediaAssetId'],
  },
  enrollments: { table: 'enrollments', columns: ['contactId', 'courseId', 'status', 'invoiceId', 'enrolledAt', 'expiresAt', 'completedAt'] },
  lessonCompletions: { table: 'lesson_completions', columns: ['enrollmentId', 'lessonId', 'completedAt'] },
  certificates: { table: 'certificates', columns: ['enrollmentId', 'serial', 'issuedAt'] },
  communities: { table: 'communities', columns: ['name', 'description', 'guidelines'] },
  communityChannels: { table: 'community_channels', columns: ['communityId', 'name'] },
  communityMembers: { table: 'community_members', columns: ['communityId', 'contactId', 'role', 'status', 'joinedAt', 'leftAt'] },
  communityPosts: {
    table: 'community_posts',
    columns: ['communityId', 'channelId', 'authorContactId', 'parentPostId', 'body', 'pinned', 'reported', 'reportReason', 'status', 'removedAt'],
    booleans: ['pinned', 'reported'],
  },
  plans: { table: 'membership_plans', columns: ['name', 'description', 'status', 'durationDays'] },
  entitlements: { table: 'plan_entitlements', columns: ['planId', 'targetKind', 'targetId'] },
  memberships: { table: 'memberships', columns: ['contactId', 'planId', 'invoiceId', 'status', 'startsAt', 'expiresAt', 'revokedAt'] },
  reviewRequests: { table: 'review_requests', columns: ['contactId', 'channel', 'status', 'message', 'sentAt'] },
  reviews: { table: 'reviews', columns: ['contactId', 'reviewRequestId', 'rating', 'text', 'source', 'reviewedAt'] },
  reviewResponses: { table: 'review_responses', columns: ['reviewId', 'body', 'status', 'publishedAt'] },
  listings: { table: 'listings', columns: ['name', 'address', 'phone', 'hoursJson', 'categoriesJson', 'syncStatus', 'lastSyncedAt', 'directoryRef'] },
} satisfies Record<string, TableSpec>

export interface BatchGRepos {
  courses: EntityRepo<G.Course>
  courseSections: EntityRepo<G.CourseSection>
  coursePrerequisites: EntityRepo<G.CoursePrerequisite>
  lessons: EntityRepo<G.Lesson>
  enrollments: EntityRepo<G.Enrollment>
  lessonCompletions: EntityRepo<G.LessonCompletion>
  certificates: EntityRepo<G.Certificate>
  communities: EntityRepo<G.Community>
  communityChannels: EntityRepo<G.CommunityChannel>
  communityMembers: EntityRepo<G.CommunityMember>
  communityPosts: EntityRepo<G.CommunityPost>
  plans: EntityRepo<G.MembershipPlan>
  entitlements: EntityRepo<G.PlanEntitlement>
  memberships: EntityRepo<G.Membership>
  reviewRequests: EntityRepo<G.ReviewRequest>
  reviews: EntityRepo<G.Review>
  reviewResponses: EntityRepo<G.ReviewResponse>
  listings: EntityRepo<G.Listing>
  /** Hard delete of one row by id, scoped to the workspace. Returns whether a row was removed. */
  deleteEntitlement(id: string): boolean
  /** Hard delete of every prerequisite edge of a course (the set is replaced as a whole). */
  deletePrerequisites(courseId: string): void
}

export function createBatchGRepos(db: Db, clock: Clock, ids: IdGenerator, ws: string): BatchGRepos {
  const make = <R extends import('../../domain/types.js').BaseRow>(spec: TableSpec): EntityRepo<R> => createEntityRepo<R>(db, clock, ids, ws, spec)
  return {
    courses: make(SPECS.courses),
    courseSections: make(SPECS.courseSections),
    coursePrerequisites: make(SPECS.coursePrerequisites),
    lessons: make(SPECS.lessons),
    enrollments: make(SPECS.enrollments),
    lessonCompletions: make(SPECS.lessonCompletions),
    certificates: make(SPECS.certificates),
    communities: make(SPECS.communities),
    communityChannels: make(SPECS.communityChannels),
    communityMembers: make(SPECS.communityMembers),
    communityPosts: make(SPECS.communityPosts),
    plans: make(SPECS.plans),
    entitlements: make(SPECS.entitlements),
    memberships: make(SPECS.memberships),
    reviewRequests: make(SPECS.reviewRequests),
    reviews: make(SPECS.reviews),
    reviewResponses: make(SPECS.reviewResponses),
    listings: make(SPECS.listings),
    deleteEntitlement: (id) => db.run('DELETE FROM plan_entitlements WHERE id = ? AND workspace_id = ?', id, ws).changes > 0,
    deletePrerequisites: (courseId) => {
      db.run('DELETE FROM course_prerequisites WHERE course_id = ? AND workspace_id = ?', courseId, ws)
    },
  }
}

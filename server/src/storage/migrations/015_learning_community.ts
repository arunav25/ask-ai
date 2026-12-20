import * as D from '../../domain/batchG.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration015: MigrationDefinition = {
  version: 15,
  name: 'learning_community',
  up(db) {
    db.exec(`
      CREATE TABLE courses (${BASE_COLUMNS},
        title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN (${inList(D.COURSE_STATUSES)})),
        instructor_user_id TEXT REFERENCES users(id), published_at TEXT
      );
      CREATE INDEX idx_courses_status ON courses(status);
      CREATE TABLE course_sections (${BASE_COLUMNS},
        course_id TEXT NOT NULL REFERENCES courses(id), title TEXT NOT NULL, position INTEGER NOT NULL
      );
      CREATE INDEX idx_course_sections_course ON course_sections(course_id, position);
      CREATE TABLE course_prerequisites (${BASE_COLUMNS},
        course_id TEXT NOT NULL REFERENCES courses(id),
        prerequisite_course_id TEXT NOT NULL REFERENCES courses(id),
        UNIQUE (course_id, prerequisite_course_id),
        CHECK (course_id <> prerequisite_course_id)
      );
      CREATE TABLE lessons (${BASE_COLUMNS},
        course_id TEXT NOT NULL REFERENCES courses(id),
        section_id TEXT NOT NULL REFERENCES course_sections(id),
        title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN (${inList(D.LESSON_STATUSES)})),
        release_mode TEXT NOT NULL CHECK (release_mode IN (${inList(D.RELEASE_MODES)})),
        release_at TEXT, release_offset_days INTEGER,
        completion_kind TEXT NOT NULL CHECK (completion_kind IN (${inList(D.COMPLETION_KINDS)})),
        completion_threshold INTEGER,
        media_asset_id TEXT,
        CHECK (release_mode <> 'fixed_date' OR release_at IS NOT NULL),
        CHECK (release_mode <> 'days_after_enrollment' OR release_offset_days >= 0)
      );
      CREATE INDEX idx_lessons_course ON lessons(course_id, status);
      CREATE INDEX idx_lessons_section ON lessons(section_id);
      CREATE TABLE enrollments (${BASE_COLUMNS},
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        course_id TEXT NOT NULL REFERENCES courses(id),
        status TEXT NOT NULL CHECK (status IN (${inList(D.ENROLLMENT_STATUSES)})),
        invoice_id TEXT REFERENCES invoices(id),
        enrolled_at TEXT NOT NULL, expires_at TEXT, completed_at TEXT,
        UNIQUE (workspace_id, contact_id, course_id)
      );
      CREATE INDEX idx_enrollments_course ON enrollments(course_id, status);
      CREATE TABLE lesson_completions (${BASE_COLUMNS},
        enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
        lesson_id TEXT NOT NULL REFERENCES lessons(id),
        completed_at TEXT NOT NULL,
        UNIQUE (enrollment_id, lesson_id)
      );
      CREATE TABLE certificates (${BASE_COLUMNS},
        enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
        serial TEXT NOT NULL, issued_at TEXT NOT NULL,
        UNIQUE (enrollment_id), UNIQUE (workspace_id, serial)
      );
      CREATE TABLE communities (${BASE_COLUMNS},
        name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', guidelines TEXT NOT NULL DEFAULT '',
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE community_channels (${BASE_COLUMNS},
        community_id TEXT NOT NULL REFERENCES communities(id), name TEXT NOT NULL,
        UNIQUE (community_id, name)
      );
      CREATE TABLE community_members (${BASE_COLUMNS},
        community_id TEXT NOT NULL REFERENCES communities(id),
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        role TEXT NOT NULL CHECK (role IN (${inList(D.MEMBER_ROLES)})),
        status TEXT NOT NULL CHECK (status IN (${inList(D.COMMUNITY_MEMBER_STATUSES)})),
        joined_at TEXT NOT NULL, left_at TEXT,
        UNIQUE (community_id, contact_id)
      );
      CREATE TABLE community_posts (${BASE_COLUMNS},
        community_id TEXT NOT NULL REFERENCES communities(id),
        channel_id TEXT NOT NULL REFERENCES community_channels(id),
        author_contact_id TEXT NOT NULL REFERENCES contacts(id),
        parent_post_id TEXT REFERENCES community_posts(id),
        body TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
        reported INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0,1)),
        report_reason TEXT,
        status TEXT NOT NULL CHECK (status IN (${inList(D.POST_STATUSES)})),
        removed_at TEXT
      );
      CREATE INDEX idx_posts_channel ON community_posts(channel_id, pinned);
      CREATE INDEX idx_posts_parent ON community_posts(parent_post_id);
      CREATE TABLE membership_plans (${BASE_COLUMNS},
        name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN (${inList(D.PLAN_STATUSES)})),
        duration_days INTEGER CHECK (duration_days IS NULL OR duration_days > 0),
        UNIQUE (workspace_id, name)
      );
      CREATE TABLE plan_entitlements (${BASE_COLUMNS},
        plan_id TEXT NOT NULL REFERENCES membership_plans(id),
        target_kind TEXT NOT NULL CHECK (target_kind IN (${inList(D.ENTITLEMENT_KINDS)})),
        target_id TEXT NOT NULL,
        UNIQUE (plan_id, target_kind, target_id)
      );
      CREATE TABLE memberships (${BASE_COLUMNS},
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        plan_id TEXT NOT NULL REFERENCES membership_plans(id),
        invoice_id TEXT REFERENCES invoices(id),
        status TEXT NOT NULL CHECK (status IN (${inList(D.MEMBERSHIP_STATUSES)})),
        starts_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT,
        UNIQUE (workspace_id, contact_id, plan_id)
      );
      CREATE INDEX idx_memberships_contact ON memberships(contact_id);
      CREATE TABLE review_requests (${BASE_COLUMNS},
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        channel TEXT NOT NULL CHECK (channel IN (${inList(D.REQUEST_CHANNELS)})),
        status TEXT NOT NULL CHECK (status IN (${inList(D.REVIEW_REQUEST_STATUSES)})),
        message TEXT NOT NULL DEFAULT '', sent_at TEXT
      );
      CREATE INDEX idx_review_requests_contact ON review_requests(contact_id);
      CREATE TABLE reviews (${BASE_COLUMNS},
        contact_id TEXT NOT NULL REFERENCES contacts(id),
        review_request_id TEXT REFERENCES review_requests(id),
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        text TEXT NOT NULL, source TEXT NOT NULL, reviewed_at TEXT NOT NULL
      );
      CREATE INDEX idx_reviews_contact ON reviews(contact_id);
      CREATE TABLE review_responses (${BASE_COLUMNS},
        review_id TEXT NOT NULL REFERENCES reviews(id), body TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (${inList(D.RESPONSE_STATUSES)})),
        published_at TEXT,
        UNIQUE (review_id)
      );
      CREATE TABLE listings (${BASE_COLUMNS},
        name TEXT NOT NULL, address TEXT, phone TEXT,
        hours_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(hours_json)),
        categories_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(categories_json)),
        sync_status TEXT NOT NULL CHECK (sync_status IN (${inList(D.SYNC_STATUSES)})),
        last_synced_at TEXT, directory_ref TEXT
      );
    `)
  },
}

export default migration015

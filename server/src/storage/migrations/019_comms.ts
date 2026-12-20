import { MESSAGE_DIRECTIONS } from '../../domain/types.js'
import { SMS_STATUSES } from '../../domain/comms.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const EMAIL_STATUSES_019 = ['draft', 'scheduled', 'sent', 'received', 'failed', 'cancelled'] as const
const EMAIL_COLUMNS = 'id, workspace_id, version, created_at, updated_at, contact_id, template_id, invoice_id, kind, status, subject, body, sent_at'

/**
 * Conversations, SMS, email and templates (M11 to M14).
 * Additive: existing rows keep their ids, timestamps and versions. The emails table is rebuilt
 * only to widen its status CHECK. Nothing references emails, so the rebuild is safe with FKs on.
 */
export const migration019: MigrationDefinition = {
  version: 19,
  name: 'comms',
  up(db) {
    db.exec(`
      ALTER TABLE crm_conversations ADD COLUMN status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed'));
      ALTER TABLE crm_conversations ADD COLUMN owner_id TEXT REFERENCES users(id);
      ALTER TABLE crm_conversations ADD COLUMN unread INTEGER NOT NULL DEFAULT 0 CHECK (unread IN (0,1));
      ALTER TABLE crm_conversations ADD COLUMN closed_at TEXT;
      CREATE INDEX idx_crm_conv_status ON crm_conversations(workspace_id, status, last_message_at);
      CREATE INDEX idx_crm_conv_owner ON crm_conversations(owner_id);

      ALTER TABLE crm_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message','internal_comment'));
      ALTER TABLE crm_messages ADD COLUMN author_id TEXT REFERENCES users(id);

      ALTER TABLE message_templates ADD COLUMN archived_at TEXT;
      ALTER TABLE message_templates ADD COLUMN variables_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(variables_json));
      ALTER TABLE message_templates ADD COLUMN head_version INTEGER NOT NULL DEFAULT 1 CHECK (head_version >= 1);
      CREATE UNIQUE INDEX uq_templates_live_name ON message_templates(workspace_id, kind, lower(name)) WHERE archived_at IS NULL;

      CREATE TABLE template_versions (${BASE_COLUMNS},
        template_id TEXT NOT NULL REFERENCES message_templates(id),
        version_no  INTEGER NOT NULL CHECK (version_no >= 1),
        subject     TEXT,
        body        TEXT NOT NULL,
        UNIQUE (template_id, version_no)
      );

      CREATE TABLE comm_opt_outs (${BASE_COLUMNS},
        contact_id   TEXT NOT NULL REFERENCES contacts(id),
        channel      TEXT NOT NULL CHECK (channel IN ('sms','email')),
        opted_out_at TEXT NOT NULL,
        source       TEXT NOT NULL,
        UNIQUE (workspace_id, contact_id, channel)
      );

      CREATE TABLE sms_messages (${BASE_COLUMNS},
        contact_id      TEXT NOT NULL REFERENCES contacts(id),
        conversation_id TEXT REFERENCES crm_conversations(id),
        template_id     TEXT REFERENCES message_templates(id),
        direction       TEXT NOT NULL CHECK (direction IN (${inList(MESSAGE_DIRECTIONS)})),
        status          TEXT NOT NULL CHECK (status IN (${inList(SMS_STATUSES)})),
        address         TEXT,
        body            TEXT NOT NULL,
        segments        INTEGER NOT NULL CHECK (segments >= 0),
        encoding        TEXT NOT NULL CHECK (encoding IN ('gsm7','ucs2')),
        scheduled_at    TEXT,
        sent_at         TEXT,
        failed_reason   TEXT,
        CHECK ((status IN ('sent','received')) = (sent_at IS NOT NULL)),
        CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
      );
      CREATE INDEX idx_sms_contact ON sms_messages(workspace_id, contact_id, status, sent_at);
      CREATE INDEX idx_sms_status ON sms_messages(workspace_id, status, scheduled_at);

      CREATE TABLE emails_new (${BASE_COLUMNS},
        contact_id      TEXT NOT NULL REFERENCES contacts(id),
        template_id     TEXT REFERENCES message_templates(id),
        invoice_id      TEXT REFERENCES invoices(id),
        kind            TEXT NOT NULL CHECK (kind IN ('reminder','general')),
        status          TEXT NOT NULL CHECK (status IN (${inList(EMAIL_STATUSES_019)})),
        subject         TEXT NOT NULL,
        body            TEXT NOT NULL,
        sent_at         TEXT,
        direction       TEXT NOT NULL DEFAULT 'outbound' CHECK (direction IN (${inList(MESSAGE_DIRECTIONS)})),
        address         TEXT,
        conversation_id TEXT REFERENCES crm_conversations(id),
        scheduled_at    TEXT,
        failed_reason   TEXT,
        CHECK ((status IN ('sent','received')) = (sent_at IS NOT NULL)),
        CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
      );
      INSERT INTO emails_new (${EMAIL_COLUMNS}) SELECT ${EMAIL_COLUMNS} FROM emails;
      DROP TABLE emails;
      ALTER TABLE emails_new RENAME TO emails;
      CREATE INDEX idx_emails_contact ON emails(contact_id, kind, status, sent_at);
      CREATE INDEX idx_emails_invoice ON emails(invoice_id);
      CREATE INDEX idx_emails_status ON emails(workspace_id, status, scheduled_at);
      CREATE UNIQUE INDEX uq_emails_open_invoice_draft ON emails(workspace_id, invoice_id, kind)
        WHERE status = 'draft' AND invoice_id IS NOT NULL AND direction = 'outbound';
    `)
    const bad = db.all('PRAGMA foreign_key_check')
    if (bad.length > 0) throw new Error(`migration 019 left ${bad.length} foreign key violations`)
  },
}

export default migration019

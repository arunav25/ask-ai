import {
  CHANNELS,
  EMAIL_KINDS,
  INVOICE_STATUSES,
  LEAD_STATUSES,
  MESSAGE_DIRECTIONS,
  TEMPLATE_KINDS,
} from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration003: MigrationDefinition = {
  version: 3,
  name: 'comms_finance',
  up(db) {
    db.exec(`
      CREATE TABLE campaigns (${BASE_COLUMNS},
        name                 TEXT NOT NULL,
        channel              TEXT NOT NULL CHECK (channel IN (${inList(CHANNELS)})),
        external_campaign_id TEXT NOT NULL,
        UNIQUE (workspace_id, external_campaign_id)
      );
      CREATE TABLE leads (${BASE_COLUMNS},
        contact_id  TEXT NOT NULL REFERENCES contacts(id),
        campaign_id TEXT REFERENCES campaigns(id),
        status      TEXT NOT NULL CHECK (status IN (${inList(LEAD_STATUSES)})),
        owner_id    TEXT REFERENCES users(id),
        source      TEXT
      );
      CREATE INDEX idx_leads_created ON leads(workspace_id, created_at);
      CREATE INDEX idx_leads_campaign ON leads(campaign_id);
      CREATE INDEX idx_leads_contact ON leads(contact_id);
      CREATE INDEX idx_leads_owner ON leads(owner_id);
      CREATE TABLE message_templates (${BASE_COLUMNS},
        name    TEXT NOT NULL,
        kind    TEXT NOT NULL CHECK (kind IN (${inList(TEMPLATE_KINDS)})),
        subject TEXT,
        body    TEXT NOT NULL
      );
      CREATE TABLE invoices (${BASE_COLUMNS},
        number       TEXT NOT NULL,
        contact_id   TEXT NOT NULL REFERENCES contacts(id),
        company_id   TEXT REFERENCES companies(id),
        status       TEXT NOT NULL CHECK (status IN (${inList(INVOICE_STATUSES)})),
        due_date     TEXT NOT NULL CHECK (due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        currency     TEXT NOT NULL,
        UNIQUE (workspace_id, number)
      );
      CREATE INDEX idx_invoices_status_due ON invoices(status, due_date);
      CREATE INDEX idx_invoices_contact ON invoices(contact_id);
      CREATE TABLE crm_conversations (${BASE_COLUMNS},
        contact_id      TEXT NOT NULL REFERENCES contacts(id),
        lead_id         TEXT REFERENCES leads(id),
        channel         TEXT NOT NULL CHECK (channel IN (${inList(CHANNELS)})),
        last_message_at TEXT
      );
      CREATE INDEX idx_crm_conv_lead ON crm_conversations(lead_id);
      CREATE INDEX idx_crm_conv_contact ON crm_conversations(contact_id);
      CREATE TABLE crm_messages (${BASE_COLUMNS},
        conversation_id TEXT NOT NULL REFERENCES crm_conversations(id) ON DELETE CASCADE,
        direction       TEXT NOT NULL CHECK (direction IN (${inList(MESSAGE_DIRECTIONS)})),
        channel         TEXT NOT NULL CHECK (channel IN (${inList(CHANNELS)})),
        body            TEXT NOT NULL,
        sent_at         TEXT NOT NULL
      );
      CREATE INDEX idx_crm_msg_conv ON crm_messages(conversation_id, direction, sent_at);
      CREATE TABLE emails (${BASE_COLUMNS},
        contact_id  TEXT NOT NULL REFERENCES contacts(id),
        template_id TEXT REFERENCES message_templates(id),
        invoice_id  TEXT REFERENCES invoices(id),
        kind        TEXT NOT NULL CHECK (kind IN (${inList(EMAIL_KINDS)})),
        status      TEXT NOT NULL CHECK (status IN (${inList(['draft', 'sent', 'failed'])})),
        subject     TEXT NOT NULL,
        body        TEXT NOT NULL,
        sent_at     TEXT,
        CHECK ((status = 'sent') = (sent_at IS NOT NULL))
      );
      CREATE INDEX idx_emails_contact ON emails(contact_id, kind, status, sent_at);
      CREATE INDEX idx_emails_invoice ON emails(invoice_id);
    `)
  },
}

export default migration003

import type * as C from '../../domain/comms.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'

export const COMMS_SPECS = {
  smsMessages: {
    table: 'sms_messages',
    columns: ['contactId', 'conversationId', 'templateId', 'direction', 'status', 'address', 'body', 'segments', 'encoding', 'scheduledAt', 'sentAt', 'failedReason'],
  },
  templateVersions: { table: 'template_versions', columns: ['templateId', 'versionNo', 'subject', 'body'] },
  commOptOuts: { table: 'comm_opt_outs', columns: ['contactId', 'channel', 'optedOutAt', 'source'] },
} satisfies Record<string, TableSpec>

export interface CommsRepos {
  smsMessages: EntityRepo<C.SmsMessage>
  templateVersions: EntityRepo<C.TemplateVersion>
  commOptOuts: EntityRepo<C.CommOptOut>
}

export function createCommsRepos(db: Db, clock: Clock, ids: IdGenerator, ws: string): CommsRepos {
  return {
    smsMessages: createEntityRepo<C.SmsMessage>(db, clock, ids, ws, COMMS_SPECS.smsMessages),
    templateVersions: createEntityRepo<C.TemplateVersion>(db, clock, ids, ws, COMMS_SPECS.templateVersions),
    commOptOuts: createEntityRepo<C.CommOptOut>(db, clock, ids, ws, COMMS_SPECS.commOptOuts),
  }
}

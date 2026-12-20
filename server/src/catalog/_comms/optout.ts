import { z } from 'zod'
import type { CommChannel } from '../../domain/comms.js'
import type { Contact } from '../../domain/types.js'
import type { Repos } from '../../storage/repos/index.js'
import { fail, must, readJson, writeJson } from '../_shared/core.js'

const prefs = z.object({ email: z.boolean().optional(), sms: z.boolean().optional(), phone: z.boolean().optional() }).strict()
const readPrefs = (c: Contact) => readJson(c.communicationPreferences, prefs, {})

/** Archived and merged contacts are treated as gone. */
export function liveContact(r: Repos, contactId: string): Contact {
  const c = must(r.contacts, contactId, 'contact')
  if (c.archived || c.mergedIntoId) fail('not_found', 'contact not found.', { entity: 'contact', id: contactId })
  return c
}

export const isOptedOut = (c: Contact, channel: CommChannel): boolean => readPrefs(c)[channel] === false

/** Returns the address to use, or fails with precondition_failed (opted_out, no_address). */
export function assertCanContact(c: Contact, channel: CommChannel): string {
  if (isOptedOut(c, channel)) fail('precondition_failed', `The contact opted out of ${channel}.`, { missing: ['opt_in'], code: 'opted_out', contactId: c.id })
  const address = channel === 'sms' ? c.phone : c.email
  if (!address) fail('precondition_failed', `The contact has no ${channel === 'sms' ? 'phone number' : 'email address'}.`, { missing: [channel === 'sms' ? 'phone' : 'email'], code: 'no_address', contactId: c.id })
  return address
}

/**
 * Sets the block flag on the contact (the one source of truth, also editable through M01) and keeps an audit row.
 * Idempotent: a second call changes nothing.
 */
export function recordOptOut(r: Repos, now: string, contactId: string, channel: CommChannel, source: string): { alreadyOptedOut: boolean; optedOutAt: string } {
  const c = liveContact(r, contactId)
  const already = isOptedOut(c, channel)
  if (!already) r.contacts.update(c.id, c.version, { communicationPreferences: writeJson({ ...readPrefs(c), [channel]: false }) })
  const audit = r.commOptOuts.find({ contactId: c.id, channel })
  if (audit) return { alreadyOptedOut: already, optedOutAt: audit.optedOutAt }
  r.commOptOuts.insert({ contactId: c.id, channel, optedOutAt: now, source })
  return { alreadyOptedOut: already, optedOutAt: now }
}

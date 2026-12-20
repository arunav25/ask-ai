import type { Opportunity, PipelineStage } from '../../domain/types.js'
import { mustExist } from './entities.js'
import { fail } from './errors.js'
import { logActivity } from './activity.js'
import type { Scope } from './scope.js'

/** The owner must exist (invalid_reference) and be active (invalid_state). */
export function assertActiveUser(s: Scope, id: string): void {
  const u = s.repos.users.get(id)
  if (!u) fail('invalid_reference', `User does not exist (id: ${id})`)
  if (!u.active) fail('invalid_state', `User is inactive (id: ${id})`)
}

/** A contact that exists and was not merged away. */
export function assertLiveContact(s: Scope, id: string): void {
  mustExist(s, 'contact', id)
  if (s.repos.contacts.getOrThrow(id).mergedIntoId) fail('invalid_reference', `Contact does not exist (id: ${id})`)
}

export function stagesOf(s: Scope, pipelineId: string): PipelineStage[] {
  return s.repos.pipelineStages.list({ where: { pipelineId }, orderBy: 'position' })
}

/**
 * Resolves where a new opportunity goes. A stage wins over a pipeline id.
 * With neither, it uses the default pipeline's first live stage.
 */
export function resolvePlacement(s: Scope, p: { pipelineId?: string; stageId?: string }): { pipelineId: string; stageId: string } {
  if (p.stageId) {
    const stage = s.repos.pipelineStages.get(p.stageId)
    if (!stage) fail('invalid_reference', `Stage does not exist (id: ${p.stageId})`)
    if (p.pipelineId && p.pipelineId !== stage.pipelineId) fail('invalid_state', `Stage belongs to another pipeline (id: ${stage.id})`)
    if (stage.archived) fail('invalid_state', `Stage is archived (id: ${stage.id})`)
    assertPipelineOpen(s, stage.pipelineId)
    return { pipelineId: stage.pipelineId, stageId: stage.id }
  }
  let pipelineId = p.pipelineId
  if (!pipelineId) {
    const def = s.repos.pipelines.find({ isDefault: true })
    if (!def || def.archived) fail('invalid_state', 'The workspace has no active default pipeline')
    pipelineId = def.id
  } else if (!s.repos.pipelines.get(pipelineId)) fail('invalid_reference', `Pipeline does not exist (id: ${pipelineId})`)
  assertPipelineOpen(s, pipelineId)
  const first = stagesOf(s, pipelineId).find((x) => !x.archived)
  if (!first) fail('invalid_state', `Pipeline has no stages (id: ${pipelineId})`)
  return { pipelineId, stageId: first.id }
}

function assertPipelineOpen(s: Scope, id: string): void {
  if (s.repos.pipelines.getOrThrow(id).archived) fail('invalid_state', `Pipeline is archived (id: ${id})`)
}

export interface NewOpportunity {
  name: string
  contactId: string | null
  companyId: string | null
  leadId: string | null
  ownerId: string | null
  valueCents: number
  currency: string
  expectedClose: string | null
  pipelineId?: string
  stageId?: string
}

/** Validates references, inserts an open opportunity and logs activity. Shared by M03.A10 and M04.A01. */
export function insertOpportunity(s: Scope, p: NewOpportunity): Opportunity {
  if (!p.contactId && !p.companyId) fail('invalid_input', 'An opportunity needs a contact or a company')
  if (p.contactId) assertLiveContact(s, p.contactId)
  if (p.companyId) mustExist(s, 'company', p.companyId)
  if (p.leadId) mustExist(s, 'lead', p.leadId)
  if (p.ownerId) assertActiveUser(s, p.ownerId)
  const place = resolvePlacement(s, p)
  const opp = s.repos.opportunities.insert({
    id: s.newId('opp'),
    name: p.name,
    contactId: p.contactId,
    companyId: p.companyId,
    leadId: p.leadId,
    pipelineId: place.pipelineId,
    stageId: place.stageId,
    ownerId: p.ownerId,
    valueCents: p.valueCents,
    currency: p.currency,
    expectedClose: p.expectedClose,
    status: 'open',
  })
  logActivity(s, { kind: 'opportunity.created', entityType: 'opportunity', entityId: opp.id, contactId: p.contactId, summary: `Opportunity created (id: ${opp.id})` })
  return opp
}

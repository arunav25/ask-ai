import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { SEED_CLOCK_ISO } from './index.js'

const WS = 'default'
const iso = (s: string): string => `${s}:00.000Z`
const J = JSON.stringify

/** Ids other code and tests rely on. */
export const AUTOMATION_FIXTURE_IDS = {
  campaigns: { welcome: 'camp-welcome-series', springPromo: 'camp-spring-promo', winback: 'camp-winback' },
  workflows: { nurture: 'wf-lead-nurture', draftInvalid: 'wf-draft-invalid', paused: 'wf-paused' },
  triggers: { newLead: 'trg-new-lead', formSubmitted: 'trg-form-submitted' },
  forms: { contactUs: 'form-contact-us', draftFeedback: 'form-draft-feedback' },
  surveys: { nps: 'survey-nps', onboarding: 'survey-onboarding', draft: 'survey-draft' },
  welcomeAudience: ['contact-j3-unbooked-1', 'contact-j3-unbooked-2', 'contact-j3-unbooked-3', 'contact-j3-booked-1', 'contact-j3-booked-2', 'contact-j3-completed-1'],
  optedOutAudience: 'contact-unique-omar',
} as const

const AUTOMATION_TABLES = [
  'campaign_audience_members', 'campaign_steps', 'campaign_events', 'workflows', 'workflow_steps', 'workflow_executions',
  'event_triggers', 'trigger_firings', 'forms', 'form_fields', 'form_submissions', 'surveys', 'survey_questions', 'survey_responses',
]

/**
 * Fixtures for modules M15 to M19. Fixed ids and timestamps, one transaction.
 * Independent of seedDomain's early return, so databases seeded before these modules gain them too.
 */
export function seedAutomation(db: Db): Record<string, number> {
  const guard = db.get('SELECT 1 AS x FROM campaigns WHERE id = ?', AUTOMATION_FIXTURE_IDS.campaigns.welcome)
  if (!guard && db.get('SELECT 1 AS x FROM contacts WHERE id = ?', 'contact-sarah-chen')) {
    const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('unused'), WS)
    const T0 = SEED_CLOCK_ISO
    db.transaction(() => {
      // M15 campaigns
      const C = AUTOMATION_FIXTURE_IDS.campaigns
      r.campaigns.insert({ id: C.welcome, createdAt: iso('2026-01-02T09:00'), name: 'Welcome Series', channel: 'email', externalCampaignId: 'CMP-WELCOME', status: 'active', goal: 'Onboard new leads', startsAt: iso('2026-01-02T15:00'), endsAt: iso('2026-01-30T15:00'), launchedAt: iso('2026-01-02T15:00') })
      r.campaigns.insert({ id: C.springPromo, createdAt: iso('2026-01-03T09:00'), name: 'Spring Promo', channel: 'email', externalCampaignId: 'CMP-SPRING', status: 'draft', goal: null, startsAt: null, endsAt: null, launchedAt: null })
      r.campaigns.insert({ id: C.winback, createdAt: iso('2025-12-10T09:00'), name: 'Win-back', channel: 'sms', externalCampaignId: 'CMP-WINBACK', status: 'paused', goal: 'Re-engage lapsed contacts', startsAt: iso('2025-12-12T15:00'), endsAt: null, launchedAt: iso('2025-12-12T15:00') })
      r.campaignSteps.insert({ id: 'cstep-welcome-1', createdAt: iso('2026-01-02T09:00'), campaignId: C.welcome, position: 1, channel: 'email', templateId: 'tpl-welcome', delayHours: 0 })
      r.campaignSteps.insert({ id: 'cstep-welcome-2', createdAt: iso('2026-01-02T09:00'), campaignId: C.welcome, position: 2, channel: 'sms', templateId: 'tpl-followup-sms', delayHours: 48 })
      r.campaignSteps.insert({ id: 'cstep-winback-1', createdAt: iso('2025-12-10T09:00'), campaignId: C.winback, position: 1, channel: 'sms', templateId: 'tpl-followup-sms', delayHours: 0 })
      const aud = [...AUTOMATION_FIXTURE_IDS.welcomeAudience, AUTOMATION_FIXTURE_IDS.optedOutAudience]
      aud.forEach((c) => r.campaignAudience.insert({ id: `caud-welcome-${c.replace(/^contact-/, '')}`, createdAt: iso('2026-01-02T09:30'), campaignId: C.welcome, contactId: c }))
      r.campaignAudience.insert({ id: 'caud-winback-omar', createdAt: iso('2025-12-10T09:30'), campaignId: C.winback, contactId: 'contact-sarah-okafor' })
      const ev = (id: string, campaignId: string, type: 'launch' | 'pause' | 'sent' | 'open' | 'click' | 'reply', contactId: string | null, stepId: string | null, at: string): void => {
        r.campaignEvents.insert({ id, createdAt: iso(at), campaignId, contactId, stepId, type, occurredAt: iso(at) })
      }
      ev('cev-welcome-launch', C.welcome, 'launch', null, null, '2026-01-02T15:00')
      const w = AUTOMATION_FIXTURE_IDS.welcomeAudience
      w.forEach((c, i) => ev(`cev-welcome-sent1-${i + 1}`, C.welcome, 'sent', c, 'cstep-welcome-1', '2026-01-02T15:01'))
      w.slice(0, 4).forEach((c, i) => ev(`cev-welcome-open1-${i + 1}`, C.welcome, 'open', c, 'cstep-welcome-1', '2026-01-02T18:00'))
      w.slice(0, 2).forEach((c, i) => ev(`cev-welcome-click1-${i + 1}`, C.welcome, 'click', c, 'cstep-welcome-1', '2026-01-02T18:05'))
      ev('cev-welcome-reply1', C.welcome, 'reply', w[0] as string, 'cstep-welcome-1', '2026-01-03T10:00')
      w.slice(0, 3).forEach((c, i) => ev(`cev-welcome-sent2-${i + 1}`, C.welcome, 'sent', c, 'cstep-welcome-2', '2026-01-04T15:00'))
      ev('cev-winback-launch', C.winback, 'launch', null, null, '2025-12-12T15:00')
      ev('cev-winback-sent', C.winback, 'sent', 'contact-sarah-okafor', 'cstep-winback-1', '2025-12-12T15:01')
      ev('cev-winback-pause', C.winback, 'pause', null, null, '2025-12-15T09:00')

      // M16 workflows
      const W = AUTOMATION_FIXTURE_IDS.workflows
      r.workflows.insert({ id: W.nurture, createdAt: iso('2025-12-20T09:00'), name: 'Lead nurture', description: 'Welcome new leads and follow up', status: 'published', publishedAt: iso('2025-12-21T09:00') })
      r.workflows.insert({ id: W.draftInvalid, createdAt: iso('2026-01-02T09:00'), name: 'Draft with problems', description: null, status: 'draft', publishedAt: null })
      r.workflows.insert({ id: W.paused, createdAt: iso('2025-12-01T09:00'), name: 'Old tagging flow', description: null, status: 'paused', publishedAt: iso('2025-12-02T09:00') })
      const step = (id: string, wf: string, position: number, type: 'send_email' | 'send_sms' | 'wait' | 'branch' | 'create_task' | 'add_tag', config: unknown): void => {
        r.workflowSteps.insert({ id, createdAt: T0, workflowId: wf, position, type, config: J(config) })
      }
      step('wstep-nurture-1', W.nurture, 1, 'send_email', { templateId: 'tpl-welcome' })
      step('wstep-nurture-2', W.nurture, 2, 'wait', { hours: 48 })
      step('wstep-nurture-3', W.nurture, 3, 'branch', { field: 'status', op: 'eq', value: 'qualified', gotoPosition: 5 })
      step('wstep-nurture-4', W.nurture, 4, 'send_sms', { templateId: 'tpl-followup-sms' })
      step('wstep-nurture-5', W.nurture, 5, 'create_task', { title: 'Call the lead', dueInDays: 2 })
      step('wstep-draft-1', W.draftInvalid, 1, 'send_email', { templateId: 'tpl-missing' })
      step('wstep-draft-2', W.draftInvalid, 2, 'wait', {})
      step('wstep-paused-1', W.paused, 1, 'add_tag', { tag: 'legacy' })
      // M17 triggers
      const G = AUTOMATION_FIXTURE_IDS.triggers
      r.triggers.insert({ id: G.newLead, createdAt: iso('2025-12-21T09:00'), name: 'New Facebook lead', eventType: 'lead_created', conditions: J({ all: [{ field: 'source', op: 'eq', value: 'facebook' }] }), workflowId: W.nurture, enabled: true })
      r.triggers.insert({ id: G.formSubmitted, createdAt: iso('2026-01-02T09:00'), name: 'Contact form submitted', eventType: 'form_submitted', conditions: '{}', workflowId: null, enabled: false })
      const firing = (id: string, trigger: string, type: 'lead_created' | 'form_submitted', payload: unknown, matched: boolean, simulated: boolean, at: string): void => {
        r.triggerFirings.insert({ id, createdAt: iso(at), triggerId: trigger, eventType: type, payload: J(payload), matched, simulated, firedAt: iso(at) })
      }
      firing('tfire-1', G.newLead, 'lead_created', { source: 'facebook', status: 'new' }, true, false, '2026-01-02T10:00')
      firing('tfire-2', G.newLead, 'lead_created', { source: 'web', status: 'new' }, false, false, '2026-01-02T11:00')
      firing('tfire-3', G.newLead, 'lead_created', { source: 'facebook' }, true, true, '2026-01-03T09:00')
      const exec = (id: string, status: 'completed' | 'failed', contactId: string, start: string, end: string, error: string | null): void => {
        r.workflowExecutions.insert({ id, createdAt: iso(start), workflowId: W.nurture, triggerId: AUTOMATION_FIXTURE_IDS.triggers.newLead, contactId, status, startedAt: iso(start), finishedAt: iso(end), error })
      }
      exec('wexec-1', 'completed', 'contact-j4-replied-1', '2026-01-02T10:00', '2026-01-02T10:01', null)
      exec('wexec-2', 'completed', 'contact-j4-replied-2', '2026-01-03T10:00', '2026-01-03T10:01', null)
      exec('wexec-3', 'failed', 'contact-j4-never-3-fb', '2026-01-04T10:00', '2026-01-04T10:01', 'Template rendering failed: missing customer.firstName')


      // M18 forms
      const F = AUTOMATION_FIXTURE_IDS.forms
      r.forms.insert({ id: F.contactUs, createdAt: iso('2025-12-15T09:00'), name: 'Contact us', description: 'Website contact form', status: 'published', publishedAt: iso('2025-12-16T09:00') })
      r.forms.insert({ id: F.draftFeedback, createdAt: iso('2026-01-02T09:00'), name: 'Feedback draft', description: null, status: 'draft', publishedAt: null })
      const field = (id: string, form: string, position: number, key: string, label: string, type: 'text' | 'email' | 'select' | 'checkbox' | 'number', required: boolean, options: string[] | null, rules: object | null): void => {
        r.formFields.insert({ id, createdAt: T0, formId: form, position, key, label, type, required, options: options && J(options), rules: rules && J(rules) })
      }
      field('ffield-contact-name', F.contactUs, 1, 'name', 'Your name', 'text', true, null, { minLength: 2, maxLength: 80 })
      field('ffield-contact-email', F.contactUs, 2, 'email', 'Email', 'email', true, null, null)
      field('ffield-contact-topic', F.contactUs, 3, 'topic', 'Topic', 'select', true, ['sales', 'support', 'other'], null)
      field('ffield-contact-subscribe', F.contactUs, 4, 'subscribe', 'Subscribe to updates', 'checkbox', false, null, null)
      field('ffield-draft-comment', F.draftFeedback, 1, 'comment', 'Comment', 'text', true, null, null)
      field('ffield-draft-score', F.draftFeedback, 2, 'score', 'Score', 'number', false, null, { min: 0, max: 10 })
      const sub = (id: string, contactId: string | null, answers: unknown, at: string): void => {
        r.formSubmissions.insert({ id, createdAt: iso(at), formId: F.contactUs, contactId, answers: J(answers), submittedAt: iso(at), simulated: true })
      }
      sub('fsub-1', 'contact-sarah-chen', { name: 'Sarah Chen', email: 'sarah.chen@acme.example.com', topic: 'sales', subscribe: true }, '2025-12-20T10:00')
      sub('fsub-2', null, { name: 'Walk In', email: 'walk.in@example.com', topic: 'support', subscribe: false }, '2025-12-22T10:00')
      sub('fsub-3', 'contact-sarah-okafor', { name: 'Sarah Okafor', email: 'sarah.okafor@northwind.example.com', topic: 'other' }, '2025-12-28T10:00')

      // M19 surveys
      const S = AUTOMATION_FIXTURE_IDS.surveys
      r.surveys.insert({ id: S.nps, createdAt: iso('2025-12-10T09:00'), name: 'NPS', description: 'Net promoter score', status: 'published', publishedAt: iso('2025-12-11T09:00'), closedAt: null })
      r.surveys.insert({ id: S.onboarding, createdAt: iso('2025-11-10T09:00'), name: 'Onboarding feedback', description: null, status: 'closed', publishedAt: iso('2025-11-11T09:00'), closedAt: iso('2025-12-11T09:00') })
      r.surveys.insert({ id: S.draft, createdAt: iso('2026-01-02T09:00'), name: 'Support satisfaction', description: null, status: 'draft', publishedAt: null, closedAt: null })
      const question = (id: string, survey: string, position: number, key: string, prompt: string, type: 'rating' | 'yes_no' | 'text' | 'single_choice', required: boolean, options: string[] | null, branching: object | null): void => {
        r.surveyQuestions.insert({ id, createdAt: T0, surveyId: survey, position, key, prompt, type, required, options: options && J(options), branching: branching && J(branching) })
      }
      question('sq-nps-score', S.nps, 1, 'score', 'How likely are you to recommend us?', 'rating', true, null, [{ when: { op: 'lt', value: 3 }, goTo: 'sq-nps-comment' }])
      question('sq-nps-recommend', S.nps, 2, 'would_recommend', 'Would you recommend us to a friend?', 'yes_no', false, null, null)
      question('sq-nps-comment', S.nps, 3, 'comment', 'Anything we can improve?', 'text', false, null, null)
      question('sq-onb-channel', S.onboarding, 1, 'channel', 'How did you hear about us?', 'single_choice', true, ['search', 'friend', 'ad'], null)
      question('sq-onb-ease', S.onboarding, 2, 'ease', 'How easy was setup?', 'rating', true, null, null)
      question('sq-draft-1', S.draft, 1, 'resolved', 'Was your issue resolved?', 'yes_no', true, null, null)
      const resp = (id: string, survey: string, contactId: string | null, answers: unknown, completed: boolean, at: string): void => {
        r.surveyResponses.insert({ id, createdAt: iso(at), surveyId: survey, contactId, answers: J(answers), completed, submittedAt: iso(at) })
      }
      resp('sresp-nps-1', S.nps, 'contact-sarah-chen', { score: 5, would_recommend: true, comment: 'Great service' }, true, '2025-12-20T12:00')
      resp('sresp-nps-2', S.nps, null, { score: 4, would_recommend: true }, false, '2025-12-21T12:00')
      resp('sresp-nps-3', S.nps, 'contact-sarah-okafor', { score: 2, comment: 'Slow replies' }, true, '2025-12-22T12:00')
      resp('sresp-nps-4', S.nps, null, { score: 3, would_recommend: false }, false, '2025-12-23T12:00')
      resp('sresp-onb-1', S.onboarding, 'contact-sarah-chen', { channel: 'friend', ease: 5 }, true, '2025-11-20T12:00')
      resp('sresp-onb-2', S.onboarding, null, { channel: 'search', ease: 3 }, true, '2025-11-21T12:00')
    })
  }
  return countAutomation(db)
}

function countAutomation(db: Db): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of AUTOMATION_TABLES) out[t] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0
  return out
}

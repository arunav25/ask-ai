import type { Scope } from './harness.js'

/**
 * Reviewed per-ID fixtures for actions that the schema-driven generator cannot satisfy on its
 * own: inputs with cross-field rules, or records that must be in a given state.
 * Most IDs need none. `allowSameOutput` entries are listed in the report and capped by MAX_ALLOWLIST.
 */
export interface Override {
  /** Explicit valid inputs, tried before generated ones. The first two that succeed become inputs A and B. */
  inputs?: unknown[]
  /**
   * Creates prerequisite state with real actions on a fresh database copy and returns inputs for that copy.
   * Tried like `inputs`. Use it when an input needs ids that only exist after setup.
   */
  build?: (s: Scope) => Promise<unknown[]>
  /** Why identical outputs for different valid inputs, or a missing second input, are legitimate. At least 20 characters. */
  allowSameOutput?: string
}

const CHEN = 'contact-sarah-chen'
const OKAFOR = 'contact-sarah-okafor'
const OMAR = 'contact-unique-omar'

export const OVERRIDES: Readonly<Record<string, Override>> = {
  // M01-M10
  'M01.A04': { inputs: [{ id: CHEN, lastName: 'Chen-Li', phone: '+1-555-0155' }, { id: OKAFOR, lastName: 'Okafor-Ng' }] },
  'M01.A09': { inputs: [{ contactId: OMAR, relatedContactId: CHEN, type: 'manager' }, { contactId: CHEN, relatedContactId: OKAFOR, type: 'referrer' }] },
  'M02.A07': { inputs: [{ companyId: 'co-acme', contactId: CHEN }, { companyId: 'co-northwind', contactId: OKAFOR }] },
  'M07.A06': { inputs: [{ noteId: 'note-acme-account', entityType: 'company', entityId: 'co-acme' }, { noteId: 'note-acme-account', entityType: 'company', entityId: 'co-northwind' }] },
  'M08.A06': { inputs: [{ tagId: 'tag-vip', entityType: 'task', entityId: 'task-chen-call' }, { tagId: 'tag-at-risk', entityType: 'task', entityId: 'task-chen-call' }] },
  'M09.A01': { inputs: [{ name: 'Acme list', module: 'contacts', filter: { all: [{ field: 'companyId', op: 'eq', value: 'co-acme' }] } }, { name: 'Open tasks', module: 'tasks', filter: { all: [{ field: 'title', op: 'contains', value: 'call' }] } }] },
  'M09.A05': { inputs: [{ id: 'sl-acme-contacts', filter: { all: [{ field: 'companyId', op: 'eq', value: 'co-northwind' }] } }, { id: 'sl-acme-contacts', filter: { all: [{ field: 'companyId', op: 'eq', value: 'co-globex' }] } }] },
  'M10.A08': { inputs: [{ id: 'cf-contact-lifecycle', value: 'customer' }, { id: 'cf-contact-lifecycle', value: 'lead' }] },
  // M11-M19
  'M12.A01': { inputs: [{ contactId: 'contact-comm-ava', body: 'SMS still works' }, { contactId: 'contact-comm-ben', body: 'Another SMS' }] },
  'M12.A03': { inputs: [{ smsId: 'sms-c-draft' }, { contactId: 'contact-comm-ben', body: 'Inline hello' }] },
  'M13.A01': { inputs: [{ contactId: 'contact-cust-d16', templateId: 'tpl-invoice-reminder', kind: 'reminder', invoiceId: 'inv-j6-d16' }, { contactId: 'contact-comm-ava', subject: 'Hello', body: 'A short draft' }] },
  'M13.A03': { inputs: [{ emailId: 'email-c-draft' }, { contactId: 'contact-comm-ben', subject: 'Inline', body: 'Inline body' }] },
  'M18.A09': { inputs: [{ formId: 'form-contact-us', contactId: CHEN, answers: { name: 'Sarah', email: 'sarah@example.com', topic: 'sales' } }, { formId: 'form-contact-us', contactId: OKAFOR, answers: { name: 'Sam', email: 'sam@example.com', topic: 'support' } }] },
  'M19.A09': { inputs: [{ surveyId: 'survey-nps', contactId: OKAFOR, answers: { score: 4 } }, { surveyId: 'survey-nps', contactId: CHEN, answers: { score: 9 } }] },
  // M20-M24
  'M20.A01': { inputs: [{ name: 'Demo calls', timezone: 'America/Chicago', hostUserId: 'u-rep-ben' }, { name: 'Support calls', timezone: 'UTC', hostUserId: 'u-rep-ana' }] },
  'M20.A05': { inputs: [{ calendarId: 'cal-sales-intro', expectedVersion: 1, timezone: 'Europe/London' }, { calendarId: 'cal-support', expectedVersion: 1, timezone: 'Europe/Paris' }] },
  'M21.A01': { inputs: [{ contactId: CHEN, calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z' }, { contactId: OMAR, calendarId: 'cal-sales-intro', startsAt: '2026-01-08T16:00:00.000Z' }] },
  'M21.A04': { inputs: [{ appointmentId: 'appt-sched-sales-1', expectedVersion: 1, startsAt: '2026-01-06T16:00:00.000Z' }, { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, startsAt: '2026-01-07T17:00:00.000Z' }] },
  'M21.A07': { inputs: [{ appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: OMAR }, { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: OKAFOR }] },
  'M21.A08': { inputs: [{ appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: CHEN }] },
  'M22.A03': { inputs: [{ calendarId: 'cal-support', date: '2026-01-11', start: '10:00', end: '11:30', note: 'Sunday' }, { calendarId: 'cal-support', date: '2026-03-09', start: '09:00', end: '10:00' }] },
  'M22.A05': { inputs: [{ calendarId: 'cal-sales-intro', startsAt: '2026-01-06T14:00:00.000Z', endsAt: '2026-01-06T17:00:00.000Z', note: 'Offsite' }, { calendarId: 'cal-support', startsAt: '2026-01-07T14:00:00.000Z', endsAt: '2026-01-07T15:00:00.000Z' }] },
  'M23.A02': { inputs: [{ pageId: 'bp-discovery' }, { slug: 'discovery-call' }] },
  'M24.A01': { inputs: [{ title: 'Small', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 1, organizerUserId: 'u-mgr-fay' }, { title: 'Demo day', startsAt: '2026-02-04T15:00:00.000Z', endsAt: '2026-02-04T16:00:00.000Z', capacity: 2, organizerUserId: 'u-mgr-fay' }] },
  // M25-M34
  'M25.A10': { inputs: [{ variantId: 'cm-var-widget-l' }] },
  'M30.A04': { inputs: [{ subscriptionId: 'cm-sub-active', priceId: 'cm-price-support-yearly' }] },
  'M31.A02': { inputs: [{ code: 'ONCE15' }, { couponId: 'cm-coupon-widgets' }] },
  'M31.A06': { inputs: [{ couponId: 'cm-coupon-save10', validFrom: '2026-01-01T00:00:00.000Z', validTo: '2026-12-31T00:00:00.000Z' }, { couponId: 'cm-coupon-save10', validFrom: '2026-01-02T00:00:00.000Z', validTo: '2026-02-01T00:00:00.000Z' }] },
  'M31.A09': { inputs: [{ couponId: 'cm-coupon-limit', currency: 'USD', lines: [{ productId: 'cm-prod-widget', subtotalCents: 5000 }] }, { couponId: 'cm-coupon-save10', currency: 'USD', lines: [{ productId: 'cm-prod-widget', subtotalCents: 10000 }] }] },
  'M32.A07': { inputs: [{ orderId: 'cm-order-draft', couponCode: 'SAVE10' }, { orderId: 'cm-order-draft', couponCode: 'ONCE15' }] },
  // M35-M46
  'M35.A07': { inputs: [{ websiteId: 'site-main', items: [{ label: 'About', pageId: 'wp-main-about' }, { label: 'Blog', url: 'https://blog.example.test' }] }, { websiteId: 'site-main', items: [{ label: 'Blog', url: 'https://blog.example.test' }] }] },
  'M36.A05': { inputs: [{ funnelId: 'fun-webinar', stepIds: ['fs-web-3', 'fs-web-1', 'fs-web-2'] }, { funnelId: 'fun-webinar', stepIds: ['fs-web-2', 'fs-web-3', 'fs-web-1'] }] },
  'M37.A06': { inputs: [{ pageId: 'lp-home', sectionIds: ['sec-home-3', 'sec-home-1', 'sec-home-2'] }, { pageId: 'lp-home', sectionIds: ['sec-home-2', 'sec-home-3', 'sec-home-1'] }] },
  'M38.A04': { inputs: [{ postId: 'post-launch', title: 'We launched!', coverAssetId: null, expectedVersion: 1 }, { postId: 'post-launch', title: 'We launched again', expectedVersion: 1 }] },
  'M40.A06': { inputs: [{ courseId: 'course-onboarding', sectionIds: ['sec-onb-2', 'sec-onb-1'] }, { courseId: 'course-onboarding', sectionIds: ['sec-onb-1', 'sec-onb-2'] }] },
  'M44.A05': { inputs: [{ planId: 'plan-basic', targetKind: 'course', targetId: 'course-advanced' }, { planId: 'plan-basic', targetKind: 'course', targetId: 'course-onboarding' }] },
  'M46.A07': { inputs: [{ listingId: 'lst-branch', hours: [{ day: 'mon', open: '08:00', close: '12:30' }, { day: 'tue', closed: true }] }, { listingId: 'lst-branch', hours: [{ day: 'wed', open: '09:00', close: '13:00' }] }] },
  // M47-M50

  // State that only exists after real actions run: each `build` creates it, so inputs name real ids.
  'M04.A05': { inputs: [{ opportunityId: 'opp-chen-acme', stageId: 'stage-qualified' }, { opportunityId: 'opp-dupco-a', stageId: 'stage-qualified' }] },
  'M05.A05': { build: async (s) => { const [a, b] = [await s.ok('M05.A01', { name: 'Short pipeline', stages: [{ name: 'Intro' }] }), await s.ok('M05.A01', { name: 'Trial pipeline', stages: [{ name: 'Start' }] })]; return [{ pipelineId: a.id }, { pipelineId: b.id }] } },
  'M05.A08': { inputs: [{ pipelineId: 'pipe-default', stageIds: ['stage-contract', 'stage-negotiation', 'stage-proposal', 'stage-qualified', 'stage-prospecting'] }, { pipelineId: 'pipe-legacy', stageIds: ['stage-legacy-2', 'stage-legacy-1'] }] },
  'M07.A07': { inputs: [{ noteId: 'note-acme-account', entityType: 'company', entityId: 'co-acme' }] },
  'M08.A07': { inputs: [{ tagId: 'tag-vip', entityType: 'contact', entityId: CHEN }, { tagId: 'tag-vip', entityType: 'company', entityId: 'co-acme' }] },
  'M10.A09': { build: async (s) => { const f = await s.ok('M10.A01', { module: 'contacts', key: 'nickname', label: 'Nickname', type: 'text' }); return [{ fieldId: f.id, entityId: CHEN, value: 'Sally' }, { fieldId: f.id, entityId: OKAFOR, value: 'Sam' }] } },
  'M11.A03': { inputs: [{ conversationId: 'conv-c-closed', ownerId: 'u-rep-ana' }, { conversationId: 'conv-c-comment', ownerId: 'u-rep-ana' }] },
  'M14.A07': { inputs: [{ templateId: 'tpl-c-sms-vars', variables: [{ name: 'customer.firstName', required: true, sample: 'Kim' }, { name: 'appointment.date', required: false }] }, { templateId: 'tpl-c-sms-vars', variables: [{ name: 'customer.firstName', required: false, sample: 'Lee' }, { name: 'appointment.date', required: true }] }] },
  'M15.A07': {
    build: async (s) => {
      const out: unknown[] = []
      for (const name of ['Launch A', 'Launch B']) {
        const x = await s.ok('M15.A01', { name, channel: 'email' })
        await s.ok('M15.A04', { campaignId: x.id, contactIds: ['contact-j3-unbooked-1', 'contact-j3-unbooked-2'] })
        await s.ok('M15.A05', { campaignId: x.id, templateId: 'tpl-welcome', channel: 'email' })
        await s.ok('M15.A06', { campaignId: x.id, startsAt: '2026-02-01T09:00:00.000Z' })
        out.push({ campaignId: x.id })
      }
      return out
    },
  },
  'M16.A04': { build: async (s) => { const [a, b] = [await s.ok('M16.A01', { name: 'Steps A' }), await s.ok('M16.A01', { name: 'Steps B' })]; return [{ workflowId: a.id, type: 'wait', config: { hours: 2 } }, { workflowId: b.id, type: 'add_tag', config: { tag: 'vip' } }] } },
  'M16.A05': {
    build: async (s) => {
      const out: unknown[] = []
      for (const [name, hours] of [['Upd A', 5], ['Upd B', 6]] as const) {
        const w = await s.ok('M16.A01', { name })
        const st = await s.ok('M16.A04', { workflowId: w.id, type: 'wait', config: { hours: 2 } })
        out.push({ workflowId: w.id, stepId: st.id, expectedVersion: st.version, config: { hours } })
      }
      return out
    },
  },
  'M17.A07': { build: async (s) => { const [a, b] = [await s.ok('M17.A01', { name: 'Trig A', eventType: 'lead_created', workflowId: 'wf-lead-nurture' }), await s.ok('M17.A01', { name: 'Trig B', eventType: 'tag_added', workflowId: 'wf-lead-nurture' })]; return [{ triggerId: a.id }, { triggerId: b.id }] } },
  'M18.A05': {
    build: async (s) => {
      const out: unknown[] = []
      for (const [name, label] of [['Form A', 'New A'], ['Form B', 'New B']]) {
        const f = await s.ok('M18.A01', { name })
        const fl = await s.ok('M18.A04', { formId: f.id, key: 'k', label: 'k', type: 'text' })
        out.push({ formId: f.id, fieldId: fl.id, expectedVersion: fl.version, label, required: true })
      }
      return out
    },
  },
  'M18.A06': {
    build: async (s) => {
      const out: unknown[] = []
      for (const name of ['Order A', 'Order B']) {
        const f = await s.ok('M18.A01', { name })
        const a = await s.ok('M18.A04', { formId: f.id, key: 'a', label: 'a', type: 'text' })
        const b = await s.ok('M18.A04', { formId: f.id, key: 'b', label: 'b', type: 'text' })
        const v = (await s.ok('M18.A02', { formId: f.id })).version
        out.push({ formId: f.id, fieldIds: [b.id, a.id], expectedVersion: v })
      }
      return out
    },
  },
  'M19.A06': {
    build: async (s) => {
      const out: unknown[] = []
      for (const name of ['Branch A', 'Branch B']) {
        const sv = await s.ok('M19.A01', { name })
        const q = (key: string) => s.ok('M19.A04', { surveyId: sv.id, key, prompt: key, type: 'rating' })
        const a = await q('a')
        await q('b')
        const d = await q('d')
        out.push({ surveyId: sv.id, questionId: a.id, expectedVersion: a.version, rules: [{ when: { op: 'lt', value: 3 }, goTo: d.id }] })
      }
      return out
    },
  },
  'M20.A10': { build: async (s) => { const [a, b] = [await s.ok('M20.A01', { name: 'Archive A', timezone: 'UTC', hostUserId: 'u-rep-ben' }), await s.ok('M20.A01', { name: 'Archive B', timezone: 'UTC', hostUserId: 'u-rep-ana' })]; return [{ calendarId: a.id, expectedVersion: a.version }, { calendarId: b.id, expectedVersion: b.version }] } },
  'M22.A01': { build: async (s) => { const [a, b] = [await s.ok('M20.A01', { name: 'Hours A', timezone: 'UTC', hostUserId: 'u-rep-ben' }), await s.ok('M20.A01', { name: 'Hours B', timezone: 'UTC', hostUserId: 'u-rep-ana' })]; return [{ calendarId: a.id, expectedVersion: a.version, windows: [{ weekday: 2, start: '13:00', end: '17:00' }] }, { calendarId: b.id, expectedVersion: b.version, windows: [{ weekday: 1, start: '09:00', end: '12:00' }] }] } },
  'M22.A10': { inputs: [{ calendarId: 'cal-sales-intro', startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T15:30:00.000Z' }, { calendarId: 'cal-sales-intro', startsAt: '2026-01-08T16:00:00.000Z', endsAt: '2026-01-08T16:30:00.000Z' }] },
  'M23.A09': { build: async (s) => { const p = await s.ok('M23.A05', { pageId: 'bp-draft', expectedVersion: 1, calendarId: 'cal-support' }); return [{ pageId: 'bp-draft', expectedVersion: p.version }] } },
  'M24.A05': { inputs: [{ eventId: 'evt-webinar-full', expectedVersion: 1, capacity: 5 }, { eventId: 'evt-workshop-open', expectedVersion: 1, capacity: 4 }] },
  'M24.A07': { inputs: [{ eventId: 'evt-workshop-open', contactId: OKAFOR }, { eventId: 'evt-webinar-full', contactId: CHEN }] },
  'M24.A09': { build: async (s) => { await s.ok('M24.A07', { eventId: 'evt-webinar-full', contactId: CHEN }); return [{ eventId: 'evt-webinar-full' }] } },
  'M24.A10': { inputs: [{ eventId: 'evt-workshop-open', contactId: 'contact-j3-booked-2' }] },
  'M32.A06': { inputs: [{ orderId: 'cm-order-draft', address: { line1: '9 Elm St', city: 'Portland', postalCode: '97201', country: 'US' } }] },
  'M35.A09': { build: async (s) => { await s.ok('M35.A10', { websiteId: 'site-main' }); return [{ websiteId: 'site-main' }] } },
  'M36.A09': { build: async (s) => { await s.ok('M36.A07', { funnelId: 'fun-draft', stepId: 'fs-draft-1', landingPageId: 'lp-home' }); await s.ok('M36.A08', { funnelId: 'fun-draft', stepId: 'fs-draft-1', goalLabel: 'Seen' }); return [{ funnelId: 'fun-draft' }] } },
  'M37.A09': { build: async (s) => { const out: unknown[] = []; for (const name of ['Fresh A', 'Fresh B']) { const p = await s.ok('M37.A01', { name }); await s.ok('M37.A05', { pageId: p.id, kind: 'text', body: 'Hi' }); out.push({ pageId: p.id }) } return out } },
  'M37.A10': { build: async (s) => { const out: unknown[] = []; for (const name of ['Gone A', 'Gone B']) { const p = await s.ok('M37.A01', { name }); await s.ok('M37.A05', { pageId: p.id, kind: 'text', body: 'Hi' }); await s.ok('M37.A09', { pageId: p.id }); out.push({ pageId: p.id }) } return out } },
  'M40.A09': { build: async (s) => { await s.ok('M41.A09', { lessonId: 'les-adv-1' }); return [{ courseId: 'course-advanced' }] } },
  'M42.A10': { build: async (s) => { await s.ok('M42.A08', { enrollmentId: 'enr-chen', lessonId: 'les-onb-3' }); return [{ enrollmentId: 'enr-chen' }] } },
  'M42.A08': { inputs: [{ enrollmentId: 'enr-expiring', lessonId: 'les-onb-1' }, { enrollmentId: 'enr-invoice', lessonId: 'les-onb-2' }], allowSameOutput: 'Each call completes one lesson of a four-lesson course, so progress and status match; the lessons and enrollments differ.' },
  'M44.A10': { inputs: [{ contactId: CHEN, targetKind: 'course', targetId: 'course-onboarding' }, { contactId: 'contact-cust-d15', targetKind: 'course', targetId: 'course-onboarding' }] },
  'M49.A07': { inputs: [{ teamId: 'team-sales', managerId: 'u-admin-gus', expectedVersion: 2 }] },
  'M50.A04': { inputs: [{ reportId: 'rpt-tickets-by-status', filters: { priority: 'high' }, expectedVersion: 1 }] },
  'M50.A06': { inputs: [{ reportId: 'rpt-tickets-by-status', groupBy: 'priority', expectedVersion: 1 }] },
}

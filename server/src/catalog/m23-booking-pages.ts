import { z } from 'zod'
import { BOOKING_PAGE_STATUSES, type BookingPage, type IntakeField, SCHED_LIMITS } from '../domain/scheduling.js'
import { defineAction, defineModule } from '../registry/index.js'
import { assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, page, pageInput, queryPage, repos } from './_shared/core.js'
import { intakeFieldErrors, intakeFieldSchema, safeHttpUrl } from './_scheduling/guards.js'
import { text, title } from './_scheduling/schemas.js'
import type { ExecutionContext } from '../registry/index.js'

const M = 'M23'
const pageId = { pageId: id }
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens.').max(80)
const url = z.string().trim().max(500)
const summary = z.object({
  id: z.string(), version: z.number().int(), slug: z.string(), title: z.string(), calendarId: z.string().nullable(), status: z.enum(BOOKING_PAGE_STATUSES),
  publishedAt: z.string().nullable(), redirectUrl: z.string().nullable(), confirmationMessage: z.string(),
})
const toSummary = (p: BookingPage): z.infer<typeof summary> => ({
  id: p.id, version: p.version, slug: p.slug, title: p.title, calendarId: p.calendarId, status: p.status, publishedAt: p.publishedAt, redirectUrl: p.redirectUrl, confirmationMessage: p.confirmationMessage,
})
const fieldOut = z.object({ key: z.string(), label: z.string(), type: z.string(), required: z.boolean(), options: z.array(z.string()).optional() })
const fieldsOf = (p: BookingPage): IntakeField[] => JSON.parse(p.intakeFieldsJson) as IntakeField[]

const checkUrl = (u: string): void => {
  if (!safeHttpUrl(u)) fail('validation_failed', 'The URL must be http or https, without credentials.', { fieldErrors: [{ key: 'redirectUrl', code: 'invalid_url', message: 'Use an http or https URL.' }] })
}
function activeCalendar(ctx: ExecutionContext, calendarId: string) {
  const cal = must(repos(ctx).calendars, calendarId, 'calendar')
  if (cal.status !== 'active') fail('invalid_state', 'The calendar is archived.', { entity: 'calendar', id: cal.id })
  return cal
}
/** Version-checked edit of one page in a transaction. */
function editPage(ctx: ExecutionContext, pageId: string, expected: number, patch: (p: BookingPage) => Partial<Omit<BookingPage, 'id' | 'workspaceId' | 'version' | 'createdAt' | 'updatedAt'>>) {
  return mapStorageErrors(() =>
    repos(ctx).transaction(() => {
      const r = repos(ctx)
      const p = must(r.bookingPages, pageId, 'booking page')
      checkVersion(p, expected, 'booking page')
      return r.bookingPages.update(p.id, expected, patch(p))
    }),
  )
}

export default defineModule({
  id: M,
  name: 'Booking Pages',
  description: 'Public booking pages: content, linked calendar, intake fields, confirmation, redirect and publishing.',
  actions: [
    defineAction({
      id: 'M23.A01', moduleId: M, name: 'Create booking page',
      description: 'Creates a draft booking page with a unique slug, optionally linked to a calendar. Use when: starting a booking page. Returns: the page.',
      input: z.object({ slug, title, body: text(SCHED_LIMITS.body).optional(), calendarId: id.optional(), redirectUrl: url.optional() }).strict(),
      output: summary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            if (i.calendarId) activeCalendar(ctx, i.calendarId)
            if (i.redirectUrl) checkUrl(i.redirectUrl)
            return toSummary(repos(ctx).bookingPages.insert({
              slug: i.slug, title: i.title, body: i.body ?? '', calendarId: i.calendarId ?? null, intakeFieldsJson: '[]', confirmationMessage: '',
              redirectUrl: i.redirectUrl ?? null, status: 'draft', publishedAt: null,
            }))
          }),
        ),
    }),
    defineAction({
      id: 'M23.A02', moduleId: M, name: 'Get booking page',
      description: 'Gets a booking page by id or slug with its intake fields and calendar name. Use when: reviewing a booking page. Returns: the page.',
      input: z.object({ pageId: id.optional(), slug: slug.optional() }).strict()
        .refine((v) => (v.pageId === undefined) !== (v.slug === undefined), { message: 'Give exactly one of pageId or slug.', path: ['pageId'] }),
      output: summary.extend({ body: z.string(), intakeFields: z.array(fieldOut), calendarName: z.string().nullable() }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const r = repos(ctx)
        const p = i.pageId ? must(r.bookingPages, i.pageId, 'booking page') : (r.bookingPages.find({ slug: i.slug as string }) ?? fail('not_found', 'booking page not found.', { entity: 'booking page', slug: i.slug }))
        const cal = p.calendarId ? r.calendars.get(p.calendarId) : undefined
        return { ...toSummary(p), body: p.body, intakeFields: fieldsOf(p), calendarName: cal?.name ?? null }
      },
    }),
    defineAction({
      id: 'M23.A03', moduleId: M, name: 'List booking pages',
      description: 'Lists booking pages, optionally by status or calendar. Use when: browsing booking pages. Returns: a page of summaries.',
      input: z.object({ status: z.enum(BOOKING_PAGE_STATUSES).optional(), calendarId: id.optional(), ...pageInput }).strict(),
      output: envelope(summary),
      effects: ['read'],
      execute: async (i, ctx) => {
        const { rows, total } = queryPage<BookingPage>(ctx, 'booking_pages', [i.status ? ['status = ?', i.status] : undefined, i.calendarId ? ['calendar_id = ?', i.calendarId] : undefined], 'slug, id', i)
        return page(rows.map(toSummary), total, i)
      },
    }),
    defineAction({
      id: 'M23.A04', moduleId: M, name: 'Update booking page content',
      description: 'Changes the title, body or slug of a booking page. The slug is locked while published. Use when: editing page text. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion, title: title.optional(), body: text(SCHED_LIMITS.body).optional(), slug: slug.optional() }).strict()
        .refine((v) => v.title !== undefined || v.body !== undefined || v.slug !== undefined, { message: 'Give at least one change.', path: ['title'] }),
      output: summary,
      effects: ['write'],
      execute: async (i, ctx) =>
        toSummary(editPage(ctx, i.pageId, i.expectedVersion, (p) => {
          if (i.slug !== undefined && i.slug !== p.slug) assertTransition('booking page', p.status, ['draft', 'unpublished'], 'change its slug')
          return { ...(i.title !== undefined && { title: i.title }), ...(i.body !== undefined && { body: i.body }), ...(i.slug !== undefined && { slug: i.slug }) }
        })),
    }),
    defineAction({
      id: 'M23.A05', moduleId: M, name: 'Link calendar to booking page',
      description: 'Links an active calendar to a booking page. Use when: choosing which calendar a page books into. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion, calendarId: id }).strict(),
      output: summary,
      effects: ['write'],
      execute: async (i, ctx) => {
        activeCalendar(ctx, i.calendarId)
        return toSummary(editPage(ctx, i.pageId, i.expectedVersion, () => ({ calendarId: i.calendarId })))
      },
    }),
    defineAction({
      id: 'M23.A06', moduleId: M, name: 'Set booking intake fields',
      description: 'Replaces the intake questions of a booking page (up to 20, unique keys, select fields need options). Use when: asking guests questions. Returns: the fields.',
      input: z.object({ ...pageId, expectedVersion, fields: z.array(intakeFieldSchema).max(SCHED_LIMITS.intakeFields) }).strict(),
      output: z.object({ pageId: z.string(), version: z.number().int(), fields: z.array(fieldOut) }),
      effects: ['write'],
      execute: async (i, ctx) => {
        const errs = intakeFieldErrors(i.fields)
        if (errs.length) fail('validation_failed', 'The intake fields are not valid.', { fieldErrors: errs })
        const p = editPage(ctx, i.pageId, i.expectedVersion, () => ({ intakeFieldsJson: JSON.stringify(i.fields) }))
        return { pageId: p.id, version: p.version, fields: fieldsOf(p) }
      },
    }),
    defineAction({
      id: 'M23.A07', moduleId: M, name: 'Set booking confirmation message',
      description: 'Sets the message shown after a booking (up to 500 characters). Use when: customizing the thank-you text. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion, message: text(SCHED_LIMITS.message) }).strict(),
      output: summary,
      effects: ['write'],
      execute: async (i, ctx) => toSummary(editPage(ctx, i.pageId, i.expectedVersion, () => ({ confirmationMessage: i.message }))),
    }),
    defineAction({
      id: 'M23.A08', moduleId: M, name: 'Set booking redirect URL',
      description: 'Sets or clears the http(s) URL guests go to after booking. Use when: sending guests to a thank-you page. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion, url: url.nullable() }).strict(),
      output: summary,
      effects: ['write'],
      execute: async (i, ctx) => {
        if (i.url !== null) checkUrl(i.url)
        return toSummary(editPage(ctx, i.pageId, i.expectedVersion, () => ({ redirectUrl: i.url })))
      },
    }),
    defineAction({
      id: 'M23.A09', moduleId: M, name: 'Publish booking page',
      description: 'Publishes a booking page that has a title, an active calendar and weekly hours. Simulated: writes a local record only. Use when: making a page live. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion }).strict(),
      output: summary,
      effects: ['write', 'external'],
      verify: { readActionId: 'M23.A02', readInput: (o) => ({ pageId: o.id }), compare: ['status'] },
      scope: { noun: 'booking pages', describe: { readActionId: 'M23.A02', readInput: (pageId) => ({ pageId }), label: (o) => `${o.title} (${o.status})`, matches: (o) => o.status !== 'published' } },
      execute: async (i, ctx) =>
        toSummary(editPage(ctx, i.pageId, i.expectedVersion, (p) => {
          assertTransition('booking page', p.status, ['draft', 'unpublished'], 'publish it')
          if (!p.title.trim()) fail('precondition_failed', 'The page needs a title.', { field: 'title' })
          const cal = p.calendarId ? repos(ctx).calendars.get(p.calendarId) : undefined
          if (!cal) fail('precondition_failed', 'Link a calendar before publishing.', { field: 'calendarId' })
          if (cal?.status !== 'active') fail('precondition_failed', 'The linked calendar is archived.', { calendarId: cal?.id })
          if (repos(ctx).availabilityRules.count({ calendarId: cal.id }) === 0) fail('precondition_failed', 'The calendar has no weekly working hours.', { calendarId: cal.id })
          return { status: 'published', publishedAt: nowIso(ctx) }
        })),
    }),
    defineAction({
      id: 'M23.A10', moduleId: M, name: 'Unpublish booking page',
      description: 'Takes a published booking page offline. Simulated: writes a local record only. Use when: retiring or pausing a page. Returns: the page.',
      input: z.object({ ...pageId, expectedVersion }).strict(),
      output: summary,
      effects: ['write', 'external', 'destructive'],
      verify: { readActionId: 'M23.A02', readInput: (o) => ({ pageId: o.id }), compare: ['status'] },
      scope: { noun: 'booking pages', describe: { readActionId: 'M23.A02', readInput: (pageId) => ({ pageId }), label: (o) => `${o.title} (${o.status})`, matches: (o) => o.status === 'published' } },
      execute: async (i, ctx) =>
        toSummary(editPage(ctx, i.pageId, i.expectedVersion, (p) => {
          assertTransition('booking page', p.status, ['published'], 'unpublish it')
          return { status: 'unpublished' }
        })),
    }),
  ],
})

import { z } from 'zod'
import { type Listing, SYNC_STATUSES, listingMissing } from '../domain/batchG.js'
import { type ExecutionContext, defineAction, defineModule } from '../registry/types.js'
import type { RowPatch } from '../storage/repos/base.js'
import { checkVersion, id, invalid, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M46'
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')
const hoursEntry = z.union([
  z.strictObject({ day: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), open: hhmm, close: hhmm }),
  z.strictObject({ day: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), closed: z.literal(true) }),
])
const hoursOut = z.array(z.record(z.string(), z.union([z.string(), z.boolean()])))
const phone = z.string().regex(/^\+?[0-9][0-9 ()-]{5,19}$/, 'Use a phone number such as +15550100')
const name = z.string().trim().min(1).max(200)
const address = z.string().trim().min(1).max(300)
const category = z.string().trim().min(1).max(60)
const listingOut = z.object({
  id: z.string(), version: z.number().int(), name: z.string(), address: z.string().nullable(), phone: z.string().nullable(),
  hours: hoursOut, categories: z.array(z.string()), syncStatus: z.enum(SYNC_STATUSES), lastSyncedAt: z.string().nullable(), directoryRef: z.string().nullable(),
})
const toListing = (l: Listing) => ({
  id: l.id, version: l.version, name: l.name, address: l.address, phone: l.phone,
  hours: JSON.parse(l.hoursJson) as Array<Record<string, string | boolean>>, categories: JSON.parse(l.categoriesJson) as string[],
  syncStatus: l.syncStatus, lastSyncedAt: l.lastSyncedAt, directoryRef: l.directoryRef,
})
/** A synced listing that changes no longer matches the directory. */
const staleIfSynced = (l: Listing): { syncStatus: 'out_of_date' } | Record<string, never> => (l.syncStatus === 'synced' ? { syncStatus: 'out_of_date' } : {})

export default defineModule({
  id: M,
  name: 'Business Listings',
  description: 'Manage business profiles in simulated directories.',
  actions: [
    defineAction({
      id: 'M46.A01', moduleId: M, name: 'Create business listing',
      description: 'Create an unpublished business listing with a name and optional address, phone and categories.',
      input: z.strictObject({ name, address: address.optional(), phone: phone.optional(), categories: z.array(category).max(10).optional() }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => toListing(r.listings.insert({
          name: input.name, address: input.address ?? null, phone: input.phone ?? null, hoursJson: '[]',
          categoriesJson: JSON.stringify([...new Set(input.categories ?? [])].sort()), syncStatus: 'not_published', lastSyncedAt: null, directoryRef: null,
        })))
      },
    }),
    defineAction({
      id: 'M46.A02', moduleId: M, name: 'Get listing details',
      description: 'Get one business listing with parsed hours, categories and the profile fields still missing.',
      input: z.strictObject({ listingId: id }),
      output: listingOut.extend({ missingFields: z.array(z.enum(['name', 'address', 'phone'])) }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const l = need(r.listings, input.listingId, 'listingId')
        return { ...toListing(l), missingFields: listingMissing(l) }
      },
    }),
    defineAction({
      id: 'M46.A03', moduleId: M, name: 'Search business listings',
      description: 'Search business listings by name text and directory sync status.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), syncStatus: z.enum(SYNC_STATUSES).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), name: z.string(), syncStatus: z.enum(SYNC_STATUSES), lastSyncedAt: z.string().nullable() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.query) { where.push("t.name LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.syncStatus) { where.push('t.sync_status = ?'); params.push(input.syncStatus) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.name AS name, t.sync_status AS syncStatus, t.last_synced_at AS lastSyncedAt',
          from: 'listings t', where, params, order: 't.name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M46.A04', moduleId: M, name: 'Update listing name', description: 'Change the name of a business listing.',
      input: z.strictObject({ listingId: id, name, expectedVersion: ver }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        return setField(ctx, input.listingId, input.expectedVersion, { name: input.name })
      },
    }),
    defineAction({
      id: 'M46.A05', moduleId: M, name: 'Update listing address', description: 'Change the street address of a business listing.',
      input: z.strictObject({ listingId: id, address, expectedVersion: ver }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        return setField(ctx, input.listingId, input.expectedVersion, { address: input.address })
      },
    }),
    defineAction({
      id: 'M46.A06', moduleId: M, name: 'Update listing phone', description: 'Change the phone number of a business listing.',
      input: z.strictObject({ listingId: id, phone, expectedVersion: ver }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        return setField(ctx, input.listingId, input.expectedVersion, { phone: input.phone })
      },
    }),
    defineAction({
      id: 'M46.A07', moduleId: M, name: 'Set listing business hours',
      description: 'Replace the weekly opening hours of a business listing. Each day is open and close times or closed.',
      input: z.strictObject({ listingId: id, hours: z.array(hoursEntry).max(7), expectedVersion: ver }).superRefine((v, c) => {
        const seen = new Set<string>()
        v.hours.forEach((h, i) => {
          if (seen.has(h.day)) c.addIssue({ code: 'custom', message: `Duplicate day ${h.day}`, path: ['hours', i, 'day'] })
          seen.add(h.day)
          if ('open' in h && h.close <= h.open) c.addIssue({ code: 'custom', message: 'close must be after open', path: ['hours', i, 'close'] })
        })
      }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = need(r.listings, input.listingId, 'listingId')
          checkVersion(l, input.expectedVersion)
          return toListing(patch(r.listings, l, input.expectedVersion, { hoursJson: JSON.stringify(input.hours), ...staleIfSynced(l) }))
        })
      },
    }),
    defineAction({
      id: 'M46.A08', moduleId: M, name: 'Set listing categories',
      description: 'Replace the categories of a business listing. Duplicates are removed and the list is sorted.',
      input: z.strictObject({ listingId: id, categories: z.array(category).min(1).max(10), expectedVersion: ver }),
      output: listingOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const l = need(r.listings, input.listingId, 'listingId')
          checkVersion(l, input.expectedVersion)
          return toListing(patch(r.listings, l, input.expectedVersion, { categoriesJson: JSON.stringify([...new Set(input.categories)].sort()), ...staleIfSynced(l) }))
        })
      },
    }),
    defineAction({
      id: 'M46.A09', moduleId: M, name: 'Publish listing to simulated directory',
      description: 'Publish a complete business listing to the simulated directory and mark it synced.',
      input: z.strictObject({ listingId: id, expectedVersion: ver }),
      output: z.object({ listingId: z.string(), version: z.number().int(), syncStatus: z.enum(SYNC_STATUSES), lastSyncedAt: z.string(), directoryRef: z.string() }),
      // external: a public directory entry. Simulated here, it only writes the listing row.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const l = need(r.listings, input.listingId, 'listingId')
          checkVersion(l, input.expectedVersion)
          const missing = listingMissing(l)
          if (missing.length) throw invalid('incomplete_profile', 'The listing needs a name, address and phone.', { missing })
          const u = patch(r.listings, l, input.expectedVersion, { syncStatus: 'synced', lastSyncedAt: iso(), directoryRef: `sim-dir-${l.id}` })
          return { listingId: u.id, version: u.version, syncStatus: u.syncStatus, lastSyncedAt: u.lastSyncedAt ?? iso(), directoryRef: u.directoryRef ?? '' }
        })
      },
    }),
    defineAction({
      id: 'M46.A10', moduleId: M, name: 'Get listing sync status',
      description: 'Get the directory sync status of a business listing, missing fields and whether changes are pending.',
      input: z.strictObject({ listingId: id }),
      output: z.object({ syncStatus: z.enum(SYNC_STATUSES), lastSyncedAt: z.string().nullable(), missingFields: z.array(z.enum(['name', 'address', 'phone'])), pendingChanges: z.boolean() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const l = need(r.listings, input.listingId, 'listingId')
        return { syncStatus: l.syncStatus, lastSyncedAt: l.lastSyncedAt, missingFields: listingMissing(l), pendingChanges: l.syncStatus !== 'synced' }
      },
    }),
  ],
})

function setField(ctx: ExecutionContext, listingId: string, expectedVersion: number | undefined, p: RowPatch<Listing>) {
  const { r } = kit(ctx)
  return tx(ctx, () => {
    const l = need(r.listings, listingId, 'listingId')
    checkVersion(l, expectedVersion)
    return toListing(patch(r.listings, l, expectedVersion, { ...p, ...staleIfSynced(l) }))
  })
}

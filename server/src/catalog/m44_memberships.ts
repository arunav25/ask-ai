import { z } from 'zod'
import { ENTITLEMENT_KINDS, MEMBERSHIP_STATUSES, type Membership, PLAN_STATUSES, type MembershipPlan, evaluateAccess, isExpired } from '../domain/batchG.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, like, listOut, need, pageIn, pageQuery, patch, tx, ver } from './_kit.js'

const M = 'M44'
type Repos = ReturnType<typeof kit>['r']
const planOut = z.object({ id: z.string(), version: z.number().int(), name: z.string(), description: z.string(), status: z.enum(PLAN_STATUSES), durationDays: z.number().int().nullable() })
const toPlan = (p: MembershipPlan) => ({ id: p.id, version: p.version, name: p.name, description: p.description, status: p.status, durationDays: p.durationDays })
const entitlementOut = z.object({ id: z.string(), planId: z.string(), targetKind: z.enum(ENTITLEMENT_KINDS), targetId: z.string() })
const membershipOut = z.object({
  id: z.string(), version: z.number().int(), contactId: z.string(), planId: z.string(), invoiceId: z.string().nullable(), status: z.enum(MEMBERSHIP_STATUSES),
  startsAt: z.string(), expiresAt: z.string().nullable(), revokedAt: z.string().nullable(),
})
const toMembership = (m: Membership) => ({
  id: m.id, version: m.version, contactId: m.contactId, planId: m.planId, invoiceId: m.invoiceId, status: m.status,
  startsAt: m.startsAt, expiresAt: m.expiresAt, revokedAt: m.revokedAt,
})
const targetRepo = (r: Repos, kind: 'course' | 'community') => (kind === 'course' ? r.courses : r.communities)

export default defineModule({
  id: M,
  name: 'Memberships',
  description: 'Manage access packages spanning courses and communities.',
  actions: [
    defineAction({
      id: 'M44.A01', moduleId: M, name: 'Create membership plan',
      description: 'Create an active membership plan with a unique name and an optional duration in days.',
      input: z.strictObject({ name: z.string().trim().min(1).max(200), description: z.string().max(2000).optional(), durationDays: z.number().int().min(1).max(3650).optional() }),
      output: planOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => toPlan(r.plans.insert({ name: input.name, description: input.description ?? '', status: 'active', durationDays: input.durationDays ?? null })))
      },
    }),
    defineAction({
      id: 'M44.A02', moduleId: M, name: 'Get membership plan',
      description: 'Get one membership plan with its entitlements resolved to course or community titles.',
      input: z.strictObject({ planId: id }),
      output: planOut.extend({ entitlements: z.array(entitlementOut.extend({ targetTitle: z.string().nullable() })) }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const p = need(r.plans, input.planId, 'planId')
        const entitlements = r.entitlements.list({ where: { planId: p.id }, orderBy: 'createdAt' }).map((e) => {
          const t = targetRepo(r, e.targetKind).get(e.targetId)
          const targetTitle = t ? ('title' in t ? t.title : t.name) : null
          return { id: e.id, planId: e.planId, targetKind: e.targetKind, targetId: e.targetId, targetTitle }
        })
        return { ...toPlan(p), entitlements }
      },
    }),
    defineAction({
      id: 'M44.A03', moduleId: M, name: 'List membership plans',
      description: 'List membership plans filtered by status or name text, with entitlement counts.',
      input: z.strictObject({ status: z.enum(PLAN_STATUSES).optional(), query: z.string().trim().min(1).max(100).optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), name: z.string(), status: z.enum(PLAN_STATUSES), entitlementCount: z.number().int() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        if (input.query) { where.push("t.name LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        return pageQuery(ctx, {
          select: 't.id AS id, t.version AS version, t.name AS name, t.status AS status, (SELECT COUNT(*) FROM plan_entitlements e WHERE e.plan_id = t.id) AS entitlementCount',
          from: 'membership_plans t', where, params, order: 't.name, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M44.A04', moduleId: M, name: 'Update plan description',
      description: 'Replace the description text of a membership plan.',
      input: z.strictObject({ planId: id, description: z.string().max(2000), expectedVersion: ver }),
      output: planOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.plans, input.planId, 'planId')
          checkVersion(p, input.expectedVersion)
          return toPlan(patch(r.plans, p, input.expectedVersion, { description: input.description }))
        })
      },
    }),
    defineAction({
      id: 'M44.A05', moduleId: M, name: 'Add plan entitlement',
      description: 'Add a course or community entitlement to a membership plan. Duplicates return the existing entitlement.',
      input: z.strictObject({ planId: id, targetKind: z.enum(ENTITLEMENT_KINDS), targetId: id }),
      output: z.object({ entitlement: entitlementOut, created: z.boolean() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.plans, input.planId, 'planId')
          need(targetRepo(r, input.targetKind) as typeof r.courses, input.targetId, 'targetId')
          if (p.status === 'archived') throw invalid('plan_archived', 'An archived plan cannot change.')
          const dup = r.entitlements.find({ planId: p.id, targetKind: input.targetKind, targetId: input.targetId })
          const e = dup ?? r.entitlements.insert({ planId: p.id, targetKind: input.targetKind, targetId: input.targetId })
          return { entitlement: { id: e.id, planId: e.planId, targetKind: e.targetKind, targetId: e.targetId }, created: !dup }
        })
      },
    }),
    defineAction({
      id: 'M44.A06', moduleId: M, name: 'Remove plan entitlement',
      description: 'Remove an entitlement from a membership plan. Members lose that access on the next check.',
      input: z.strictObject({ entitlementId: id }),
      output: z.object({ removed: z.boolean(), planId: z.string() }),
      // destructive: deletes the entitlement row and removes members' access.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const e = need(r.entitlements, input.entitlementId, 'entitlementId')
          return { removed: r.deleteEntitlement(e.id), planId: e.planId }
        })
      },
    }),
    defineAction({
      id: 'M44.A07', moduleId: M, name: 'Grant membership to contact',
      description: 'Grant a contact a membership plan. Expiry defaults to the plan duration. Revoked memberships are reactivated.',
      input: z.strictObject({ contactId: id, planId: id, expiresAt: iso.optional().describe('ISO-8601 UTC instant'), invoiceId: id.optional() }),
      output: z.object({ membership: membershipOut, created: z.boolean() }),
      // write: grants access only. Nothing is sent outside the system.
      effects: ['write'],
      async execute(input, ctx) {
        const { r, now, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const contact = need(r.contacts, input.contactId, 'contactId')
          const plan = need(r.plans, input.planId, 'planId')
          if (input.invoiceId) need(r.invoices, input.invoiceId, 'invoiceId')
          if (plan.status !== 'active') throw invalid('plan_archived', 'Only an active plan can be granted.')
          const expiresAt = input.expiresAt ?? (plan.durationDays ? new Date(now().getTime() + plan.durationDays * 86_400_000).toISOString() : null)
          const existing = r.memberships.find({ contactId: contact.id, planId: plan.id })
          if (!existing) {
            return { membership: toMembership(r.memberships.insert({ contactId: contact.id, planId: plan.id, invoiceId: input.invoiceId ?? null, status: 'active', startsAt: nowIso(), expiresAt, revokedAt: null })), created: true }
          }
          if (existing.status === 'revoked') {
            return { membership: toMembership(r.memberships.update(existing.id, existing.version, { status: 'active', startsAt: nowIso(), expiresAt, revokedAt: null, invoiceId: input.invoiceId ?? existing.invoiceId })), created: true }
          }
          if (isExpired(existing.expiresAt, now()) && input.expiresAt) {
            return { membership: toMembership(r.memberships.update(existing.id, existing.version, { expiresAt })), created: false }
          }
          return { membership: toMembership(existing), created: false }
        })
      },
    }),
    defineAction({
      id: 'M44.A08', moduleId: M, name: 'Set membership expiry',
      description: 'Set or clear the expiry date of a contact membership.',
      input: z.strictObject({ membershipId: id, expiresAt: iso.nullable().describe('ISO-8601 UTC instant, or null to clear'), expectedVersion: ver }),
      output: membershipOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const m = need(r.memberships, input.membershipId, 'membershipId')
          checkVersion(m, input.expectedVersion)
          if (m.status === 'revoked') throw invalid('membership_revoked', 'A revoked membership cannot change expiry.')
          return toMembership(patch(r.memberships, m, input.expectedVersion, { expiresAt: input.expiresAt }))
        })
      },
    }),
    defineAction({
      id: 'M44.A09', moduleId: M, name: 'Revoke membership',
      description: 'Revoke a contact membership immediately, ending all access it gives.',
      input: z.strictObject({ membershipId: id, expectedVersion: ver }),
      output: membershipOut,
      // destructive: ends the contact's access.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const m = need(r.memberships, input.membershipId, 'membershipId')
          checkVersion(m, input.expectedVersion)
          if (m.status === 'revoked') return toMembership(m)
          return toMembership(patch(r.memberships, m, input.expectedVersion, { status: 'revoked', revokedAt: nowIso() }))
        })
      },
    }),
    defineAction({
      id: 'M44.A10', moduleId: M, name: 'Check member access',
      description: 'Check whether a contact has membership access to a course or community, with the reason.',
      input: z.strictObject({ contactId: id, targetKind: z.enum(ENTITLEMENT_KINDS), targetId: id }),
      output: z.object({ allowed: z.boolean(), reason: z.enum(['ok', 'no_membership', 'revoked', 'expired', 'no_entitlement']), membershipId: z.string().optional() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r, now } = kit(ctx)
        need(r.contacts, input.contactId, 'contactId')
        const ms = r.memberships.list({ where: { contactId: input.contactId } }).map((m) => ({
          id: m.id, status: m.status, expiresAt: m.expiresAt,
          entitlements: r.entitlements.list({ where: { planId: m.planId } }).map((e) => ({ kind: e.targetKind, targetId: e.targetId })),
        }))
        return evaluateAccess(ms, input.targetKind, input.targetId, now())
      },
    }),
  ],
})

import { z } from 'zod'
import type { TaxRule } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { Category, Cents, ExpectedVersion, Id, IsoDate, Name, Qty, Region } from './_commerce/schemas.js'
import { computeTax, pickTaxRule } from './_commerce/tax.js'
import { isExempt } from './_commerce/pricing.js'

const Rate = z.number().int().min(0).max(100_000)
const RuleOut = z.object({
  id: z.string(),
  version: z.number().int(),
  region: z.string(),
  category: z.string().nullable(),
  rateBps: z.number().int(),
  inclusive: z.boolean(),
  active: z.boolean(),
})
const rule = (t: TaxRule) => ({ id: t.id, version: t.version, region: t.region, category: t.category, rateBps: t.rateBps, inclusive: t.inclusive, active: t.active })

/** Two active rules for the same region and category would make the choice ambiguous. */
function assertNoClash(k: Kit, region: string, category: string | null, selfId?: string): void {
  const clash = k.r.taxRules.list({ where: { region, active: true } }).find((x) => x.id !== selfId && x.category === category)
  if (clash) fail('duplicate', 'An active tax rule already covers this region and category.', { taxRuleId: clash.id })
}
const activeRule = (t: TaxRule): void => {
  if (!t.active) fail('invalid_state', 'The tax rule is inactive.', { entity: 'tax_rules', id: t.id })
}

export default defineModule({
  id: 'M34',
  name: 'Tax Rules',
  description: 'Configure tax calculations for simulated sales.',
  actions: [
    commerceAction({
      id: 'M34.A01',
      name: 'Create tax rule',
      description: 'Create an active tax rule for a region and optional product tax category, with a rate in basis points.',
      input: z.object({ region: Region, category: Category.optional(), rateBps: Rate, inclusive: z.boolean().default(false) }),
      output: RuleOut,
      effects: ['write'],
      run: (i, k) => {
        assertNoClash(k, i.region, i.category ?? null)
        return rule(k.r.taxRules.insert({ id: k.newId('tax'), region: i.region, category: i.category ?? null, rateBps: i.rateBps, inclusive: i.inclusive, active: true }))
      },
    }),
    commerceAction({
      id: 'M34.A02',
      name: 'Get tax rule',
      description: 'Get one tax rule by id.',
      input: z.object({ taxRuleId: Id }),
      output: RuleOut,
      effects: ['read'],
      run: (i, k) => rule(k.r.taxRules.getOrThrow(i.taxRuleId)),
    }),
    commerceAction({
      id: 'M34.A03',
      name: 'List tax rules',
      description: 'List tax rules, optionally by region, category or active flag.',
      input: z.object({ region: Region.optional(), category: Category.optional(), active: z.boolean().optional(), ...PageIn }),
      output: pageOut(RuleOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.region && { region: i.region }), ...(i.category && { category: i.category }), ...(i.active !== undefined && { active: i.active }) }
        const page = paginate(k.r.taxRules.list({ where, orderBy: 'region' }), i)
        return { items: page.items.map(rule), total: page.total }
      },
    }),
    commerceAction({
      id: 'M34.A04',
      name: 'Set tax rate',
      description: 'Set the rate in basis points of an active tax rule.',
      input: z.object({ taxRuleId: Id, rateBps: Rate, expectedVersion: ExpectedVersion }),
      output: RuleOut,
      effects: ['write'],
      run: (i, k) => {
        const t = k.r.taxRules.getOrThrow(i.taxRuleId)
        guard(t, i.expectedVersion, 'tax_rules')
        activeRule(t)
        return rule(patch(k.r.taxRules, t.id, { rateBps: i.rateBps }))
      },
    }),
    commerceAction({
      id: 'M34.A05',
      name: 'Set applicable region',
      description: 'Set the region of an active tax rule.',
      input: z.object({ taxRuleId: Id, region: Region, expectedVersion: ExpectedVersion }),
      output: RuleOut,
      effects: ['write'],
      run: (i, k) => {
        const t = k.r.taxRules.getOrThrow(i.taxRuleId)
        guard(t, i.expectedVersion, 'tax_rules')
        activeRule(t)
        assertNoClash(k, i.region, t.category, t.id)
        return rule(patch(k.r.taxRules, t.id, { region: i.region }))
      },
    }),
    commerceAction({
      id: 'M34.A06',
      name: 'Set product tax category',
      description: 'Set the product tax category of an active tax rule, or null for all categories.',
      input: z.object({ taxRuleId: Id, category: Category.nullable(), expectedVersion: ExpectedVersion }),
      output: RuleOut,
      effects: ['write'],
      run: (i, k) => {
        const t = k.r.taxRules.getOrThrow(i.taxRuleId)
        guard(t, i.expectedVersion, 'tax_rules')
        activeRule(t)
        assertNoClash(k, t.region, i.category, t.id)
        return rule(patch(k.r.taxRules, t.id, { category: i.category }))
      },
    }),
    commerceAction({
      id: 'M34.A07',
      name: 'Set tax-inclusive pricing',
      description: 'Set whether prices already include tax for an active tax rule.',
      input: z.object({ taxRuleId: Id, inclusive: z.boolean(), expectedVersion: ExpectedVersion }),
      output: RuleOut,
      effects: ['write'],
      run: (i, k) => {
        const t = k.r.taxRules.getOrThrow(i.taxRuleId)
        guard(t, i.expectedVersion, 'tax_rules')
        activeRule(t)
        return rule(patch(k.r.taxRules, t.id, { inclusive: i.inclusive }))
      },
    }),
    commerceAction({
      id: 'M34.A08',
      name: 'Record customer tax exemption',
      description: 'Record or replace the tax exemption of a contact. Optional end date.',
      input: z.object({ contactId: Id, reason: Name, certificateRef: Name.optional(), validTo: IsoDate.optional() }),
      output: z.object({ id: z.string(), version: z.number().int(), contactId: z.string(), validTo: z.string().nullable(), created: z.boolean() }),
      effects: ['write'],
      run: (i, k) => {
        k.r.contacts.getOrThrow(i.contactId)
        const values = { reason: i.reason, certificateRef: i.certificateRef ?? null, validTo: i.validTo ?? null }
        const existing = k.r.taxExemptions.find({ contactId: i.contactId })
        const row = existing
          ? patch(k.r.taxExemptions, existing.id, values)
          : k.r.taxExemptions.insert({ id: k.newId('exempt'), contactId: i.contactId, ...values })
        return { id: row.id, version: row.version, contactId: row.contactId, validTo: row.validTo, created: !existing }
      },
    }),
    commerceAction({
      id: 'M34.A09',
      name: 'Calculate tax for order',
      description: 'Calculate tax for priced lines in a region. Read-only. Honours exemptions and inclusive rules.',
      input: z.object({
        region: Region,
        contactId: Id.optional(),
        lines: z.array(z.object({ productId: Id.optional(), category: Category.optional(), amountCents: Cents, quantity: Qty.default(1) })).min(1).max(100),
      }),
      output: z.object({
        lines: z.array(z.object({ ruleId: z.string().nullable(), rateBps: z.number().int(), inclusive: z.boolean(), exempt: z.boolean(), netCents: z.number().int(), taxCents: z.number().int(), grossCents: z.number().int() })),
        totalNetCents: z.number().int(),
        totalTaxCents: z.number().int(),
        totalGrossCents: z.number().int(),
        exempt: z.boolean(),
      }),
      effects: ['read'],
      run: (i, k) => {
        if (i.contactId) k.r.contacts.getOrThrow(i.contactId)
        const exempt = isExempt(k.r, i.contactId ?? null, k.today)
        const rules = k.r.taxRules.list({ where: { active: true } })
        const lines = i.lines.map((l, n) => {
          if (l.productId && l.category) fail('invalid_input', 'Give a product or a category, not both.', { path: `lines.${n}` })
          const category = l.category ?? (l.productId ? k.r.products.getOrThrow(l.productId).taxCategory : null)
          return computeTax(l.amountCents * l.quantity, pickTaxRule(rules, i.region, category), exempt)
        })
        const sum = (f: (x: (typeof lines)[number]) => number): number => lines.reduce((a, x) => a + f(x), 0)
        return { lines, totalNetCents: sum((x) => x.netCents), totalTaxCents: sum((x) => x.taxCents), totalGrossCents: sum((x) => x.grossCents), exempt }
      },
    }),
    commerceAction({
      id: 'M34.A10',
      name: 'Deactivate tax rule',
      description: 'Deactivate a tax rule so it no longer applies to new calculations.',
      input: z.object({ taxRuleId: Id, expectedVersion: ExpectedVersion }),
      output: RuleOut,
      effects: ['destructive'],
      run: (i, k) => {
        const t = k.r.taxRules.getOrThrow(i.taxRuleId)
        guard(t, i.expectedVersion, 'tax_rules')
        activeRule(t)
        return rule(patch(k.r.taxRules, t.id, { active: false }))
      },
    }),
  ],
})

import { z } from 'zod'
import { type CustomerFacts, type OpenDraft, type ReminderDecision, type SkipRules, REMINDER_POLICY, decideReminders, isOpenTicket } from '../domain/reminders.js'
import { REMINDERS_ID, type PlanStep } from './types.js'

export { REMINDERS_ID }

/** The derived step of J6: reminder drafts for overdue invoices, with the customer rules applied in code. */
export const REMINDERS_NAME = 'Draft invoice reminders'

const ref = z.object({ $ref: z.string() }).strict()
/** References and two flags only. Invoice, customer and template ids never come from the model as literals. */
export const remindersInput = z.object({
  invoices: ref,
  total: ref.optional(),
  template: ref,
  skip: z.object({ remindedThisWeek: z.boolean().default(true), openTicket: z.boolean().default(false) }).strict().default({ remindedThisWeek: true, openTicket: false }),
})

/** What code decided. It is stored in the held plan, so approval runs exactly this. */
export interface RemindersRecord extends ReminderDecision {
  skip: SkipRules
  invoiceTotal: number
}

export const REMINDERS_PROMPT = `${REMINDERS_ID} ${REMINDERS_NAME} [write] - Drafts one reminder email per overdue invoice and never sends. Use when: the user wants reminders drafted for overdue invoices, or adds a skip rule to an earlier reminder run. Code reads each customer's reminder history and open tickets and decides: never list customers or invoices.
  args: {invoices:{"$ref":"<overdue step>.items"}, total:{"$ref":"<overdue step>.total"}, template:{"$ref":"<template search step>.items[].id"}, skip:{remindedThisWeek:boolean (default true), openTicket:boolean (default false)}}
  Needs two read steps first: M28.A10 (overdue invoices, moreThanDays is the user's number) and M14.A03 (find the reminder template). List both in dependsOn. For a follow-up such as "also skip anyone with an open support ticket", plan the same reads and this step again with the extra skip flag.`

/** The actions a reminders step is written from. They get full schemas when all of them are candidates. */
export const REMINDERS_NEEDS = ['M28.A10', 'M14.A03', 'M13.A01'] as const

/** Offered when the shortlist can read overdue invoices, find the template and draft. The history, render and ticket reads are added by code. */
export const remindersOffered = (shortlist: ReadonlySet<string> | readonly string[]): boolean => {
  const has = (id: string) => (Array.isArray(shortlist) ? shortlist.includes(id) : (shortlist as ReadonlySet<string>).has(id))
  return REMINDERS_NEEDS.every(has)
}

/** The actions a follow-up needs on its shortlist after a reminders step. */
export const REMINDERS_EXPANDS_TO = ['M28.A10', 'M14.A03', 'M13.A07', 'M14.A09', 'M13.A01', 'M47.A03', 'M13.A05'] as const

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface ReminderInputs {
  invoices: Array<{ id: string; contactId: string }>
  total: number
  template: string
  skip: SkipRules
}

/** Reads the resolved step args. A shape that is not the expected one gives undefined, and nothing is changed. */
export function readReminderInputs(args: unknown, earlier: SkipRules | undefined): ReminderInputs | undefined {
  if (!isObj(args) || !Array.isArray(args.invoices) || typeof args.template !== 'string') return undefined
  const skip = remindersInput.shape.skip.safeParse(args.skip ?? {})
  if (!skip.success) return undefined
  const invoices: ReminderInputs['invoices'] = []
  for (const x of args.invoices) {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.contactId !== 'string') return undefined
    invoices.push({ id: x.id, contactId: x.contactId })
  }
  const total = typeof args.total === 'number' ? args.total : invoices.length
  // A skip rule from an earlier turn of this conversation stays on: a repeated or later turn cannot drop it.
  return { invoices, total, template: args.template, skip: { remindedThisWeek: skip.data.remindedThisWeek || !!earlier?.remindedThisWeek, openTicket: skip.data.openTicket || !!earlier?.openTicket } }
}

export const customersOf = (invoices: ReadonlyArray<{ contactId: string }>, cap = REMINDER_POLICY.maxInvoices): string[] => [...new Set(invoices.slice(0, cap).map((i) => i.contactId))]

/** The reads of phase one: per customer the reminder history, the open reminder drafts and (with the rule) the tickets. */
export function readSteps(stepId: string, customers: readonly string[], skip: SkipRules, week: { start: string; end: string }): PlanStep[] {
  return customers.flatMap((contactId, k): PlanStep[] => [
    { id: `${stepId}_h${k}`, actionId: 'M13.A07', args: { contactId, kind: 'reminder', status: 'sent', from: week.start, to: week.end, limit: 1 }, dependsOn: [], group: contactId },
    { id: `${stepId}_o${k}`, actionId: 'M13.A07', args: { contactId, kind: 'reminder', status: 'draft', limit: 50 }, dependsOn: [], group: contactId },
    ...(skip.openTicket ? [{ id: `${stepId}_k${k}`, actionId: 'M47.A03', args: { contactId, limit: 50 }, dependsOn: [], group: contactId }] : []),
  ])
}

interface ReadRecord {
  status: string
  output?: unknown
}

/** Turns the read results into per-customer facts. A failed or cut-short read is `unknown`, which skips the customer. */
export function factsFrom(stepId: string, customers: readonly string[], skip: SkipRules, rec: (id: string) => ReadRecord | undefined): Map<string, CustomerFacts> {
  const out = new Map<string, CustomerFacts>()
  customers.forEach((contactId, k) => {
    const hist = rec(`${stepId}_h${k}`)
    const open = rec(`${stepId}_o${k}`)
    const tix = rec(`${stepId}_k${k}`)
    const histOut = hist?.status === 'succeeded' && isObj(hist.output) && typeof hist.output.total === 'number' ? hist.output.total : undefined
    const draftsOk = open?.status === 'succeeded' && isObj(open.output) && Array.isArray(open.output.items) && typeof open.output.total === 'number' && open.output.total <= open.output.items.length
    const openDrafts: OpenDraft[] = draftsOk
      ? ((open?.output as { items: unknown[] }).items.filter(isObj).flatMap((e) => (typeof e.id === 'string' && typeof e.invoiceId === 'string' && typeof e.version === 'number' ? [{ invoiceId: e.invoiceId, emailId: e.id, version: e.version }] : [])))
      : []
    const tixItems = tix?.status === 'succeeded' && isObj(tix.output) && Array.isArray(tix.output.items) && typeof tix.output.total === 'number' && tix.output.total <= tix.output.items.length ? tix.output.items.filter(isObj) : undefined
    out.set(contactId, {
      // Without the open drafts a second draft could be made, so an unreadable list counts as unknown too.
      remindedThisWeek: histOut === undefined || !draftsOk ? 'unknown' : histOut > 0,
      openTicket: !skip.openTicket ? false : tixItems === undefined ? 'unknown' : tixItems.some((t) => typeof t.status === 'string' && isOpenTicket(t.status as never)),
      openDrafts,
    })
  })
  return out
}

/** The decision and the write steps it leads to: a render and a draft per new invoice, a withdrawal per draft of this run that must go. */
export function expandReminders(a: { stepId: string; inputs: ReminderInputs; facts: ReadonlyMap<string, CustomerFacts>; runDrafts: ReadonlySet<string> }): { record: RemindersRecord; children: PlanStep[] } {
  const d = decideReminders({ invoices: a.inputs.invoices, total: a.inputs.total, facts: a.facts, skip: a.inputs.skip, runDrafts: a.runDrafts })
  const record: RemindersRecord = { ...d, skip: a.inputs.skip, invoiceTotal: a.inputs.total }
  // A draft is local and unsent, so it is not counted as a bulk write: scopeTarget is empty. A withdrawal names its email.
  const drafts = d.drafts.flatMap((x, i): PlanStep[] => [
    { id: `${a.stepId}_r${i}`, actionId: 'M14.A09', args: { templateId: a.inputs.template, invoiceId: x.invoiceId }, dependsOn: [], group: x.contactId },
    {
      id: `${a.stepId}_d${i}`,
      actionId: 'M13.A01',
      args: { contactId: x.contactId, templateId: a.inputs.template, subject: { $ref: `${a.stepId}_r${i}.subject` }, body: { $ref: `${a.stepId}_r${i}.body` }, kind: 'reminder', invoiceId: x.invoiceId },
      dependsOn: [`${a.stepId}_r${i}`],
      group: x.contactId,
      scopeTarget: [],
    },
  ])
  const withdrawals = d.withdraw.map((w, i): PlanStep => ({ id: `${a.stepId}_w${i}`, actionId: 'M13.A05', args: { emailId: w.emailId, expectedVersion: w.version }, dependsOn: [], group: w.contactId }))
  return { record, children: [...drafts, ...withdrawals] }
}

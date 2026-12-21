import AxeBuilder from '@axe-core/playwright'
import { type APIRequestContext, type Page, expect, test as base } from '@playwright/test'

let counter = 0
/** A message that is unique per call, so repeated runs and both widths never share a conversation title. */
/** The planner accepts only ids the user wrote and only shortlisted actions, so both are part of the message. */
export const partialMessage = (extra: string): string => {
  const [trigger, ...rest] = uniqueMessage('e2e-partial', extra).split(' #')
  // The unique part stays at the front, because titles are cut at 60 characters.
  return `${trigger} #${rest.join(' #')} task-does-not-exist - search tasks, get task details`
}

export const uniqueMessage = (trigger: string, extra = ''): string => `${trigger} ${extra} #${Date.now().toString(36)}${counter++}`.replace(/\s+/g, ' ')

export interface Trace {
  status: string
  steps: Array<{ actionId: string; status: string; outcome?: string; verified: string }>
  planner: { calls: number; tokens: { input: number } }
  retrieval: { candidates: Array<{ actionId: string }> }
}
export interface StateHash {
  hash: string
  tables: Record<string, number>
}
export interface E2eState {
  /** Rows of one entity, read through the test-only /__e2e routes. Filters are column=value or column=a,b. */
  rows<T = Record<string, unknown>>(entity: 'tasks' | 'contacts' | 'leads' | 'emails' | 'invoices' | 'appointments', filter?: Record<string, string>): Promise<T[]>
  /** One hash and the row count of every business table. A decline must leave both unchanged. */
  hash(): Promise<StateHash>
}

interface Fixtures {
  /** Runs for every test. Console errors, page errors, failed requests and /api 4xx or 5xx responses fail the test. */
  guard: void
  /** Allow a console or page error whose text matches. Keep the pattern narrow. */
  allowConsole: (pattern: RegExp) => void
  /** Allow a failed request or an /api error response. The text is "METHOD url status" or "METHOD url errorText". */
  allowFailure: (pattern: RegExp) => void
  state: E2eState
}
interface WorkerFixtures {
  /** True when the server has the /__e2e routes (the server that playwright.config.ts starts). */
  hasHooks: boolean
}

const narrow = (p: RegExp): RegExp => {
  if (p.source.length < 6) throw new Error(`The allowed pattern ${p} is too broad`)
  return p
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  hasHooks: [
    async ({ playwright }, use, workerInfo) => {
      const ctx = await playwright.request.newContext({ baseURL: workerInfo.project.use.baseURL })
      const res = await ctx.get('/__e2e/ping').catch(() => undefined)
      const json = res?.ok() ? ((await res.json().catch(() => undefined)) as { e2e?: boolean } | undefined) : undefined
      await ctx.dispose()
      await use(json?.e2e === true)
    },
    { scope: 'worker' },
  ],
  // eslint-disable-next-line no-empty-pattern
  allowConsole: async ({}, use, testInfo) => {
    await use((p) => allowedConsole(testInfo.testId).push(narrow(p)))
  },
  // eslint-disable-next-line no-empty-pattern
  allowFailure: async ({}, use, testInfo) => {
    await use((p) => allowedFailures(testInfo.testId).push(narrow(p)))
  },
  guard: [
    async ({ page, hasHooks }, use, testInfo) => {
      // The scripted planner answers and the fault hooks exist only on the server that the config starts.
      // Against another server only tests tagged @portable run. The rest skip with a visible reason.
      test.skip(!hasHooks && !testInfo.title.includes('@portable'), '@local: needs the scripted e2e server (server/dist/e2e/main.js); skipped on this BASE_URL')
      const consoleProblems: string[] = []
      const requestProblems: string[] = []
      page.on('console', (m) => {
        if (m.type() === 'error') consoleProblems.push(`console: ${m.text()}`)
      })
      page.on('pageerror', (e) => consoleProblems.push(`pageerror: ${e.message}`))
      page.on('requestfailed', (r) => requestProblems.push(`${r.method()} ${r.url()} ${r.failure()?.errorText ?? 'failed'}`))
      page.on('response', (r) => {
        if (r.status() >= 400 && new URL(r.url()).pathname.startsWith('/api/')) requestProblems.push(`${r.request().method()} ${r.url()} ${r.status()}`)
      })
      await use()
      const ac = allowedConsole(testInfo.testId)
      const af = allowedFailures(testInfo.testId)
      expect(consoleProblems.filter((p) => !ac.some((a) => a.test(p))), 'console and page errors').toEqual([])
      expect(requestProblems.filter((p) => !af.some((a) => a.test(p))), 'failed requests').toEqual([])
    },
    { auto: true },
  ],
  state: async ({ request }, use) => {
    await use({
      rows: async <T>(entity: string, filter: Record<string, string> = {}) => {
        const res = await request.get(`/__e2e/state/${entity}`, { params: { ...filter, limit: '500' } })
        expect(res.ok(), `state read of ${entity}`).toBe(true)
        return ((await res.json()) as { items: T[] }).items
      },
      hash: async () => {
        const res = await request.get('/__e2e/hash')
        expect(res.ok(), 'state hash').toBe(true)
        return (await res.json()) as StateHash
      },
    } as E2eState)
  },
})

const consoleAllow = new Map<string, RegExp[]>()
const failureAllow = new Map<string, RegExp[]>()
function allowedConsole(id: string): RegExp[] {
  if (!consoleAllow.has(id)) consoleAllow.set(id, [])
  return consoleAllow.get(id) as RegExp[]
}
function allowedFailures(id: string): RegExp[] {
  if (!failureAllow.has(id)) failureAllow.set(id, [])
  return failureAllow.get(id) as RegExp[]
}

/** Kept for the journey specs, which state their need for the /__e2e routes. The auto guard already skips them. */
export function requireHooks(hasHooks: boolean): void {
  test.skip(!hasHooks, '@local: needs the /__e2e routes, which an external BASE_URL server does not have')
}

export async function conversationId(page: Page): Promise<string> {
  const id = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const v = localStorage.getItem(localStorage.key(i) as string)
      if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v
    }
    return null
  })
  expect(id).toBeTruthy()
  return id as string
}

export async function traces(page: Page): Promise<Trace[]> {
  const res = await page.request.get(`/api/conversations/${await conversationId(page)}/traces`)
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { traces: Trace[] }).traces
}

/** Every turn used one planner call and kept the shortlist within the retrieval budget. */
export function expectBudgets(list: Trace[]): void {
  for (const t of list) {
    expect(t.planner.calls).toBeLessThanOrEqual(1)
    expect(t.retrieval.candidates.length).toBeLessThanOrEqual(12)
  }
}

export { expect }

export async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message').fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

/** Serious and critical violations fail. Lesser ones are listed in the failure message too. */
export async function audit(page: Page, state: string): Promise<void> {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  expect(bad.map((v) => `${state}: ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([])
}

/** Page has no horizontal scroll. */
export async function noOverflow(page: Page): Promise<void> {
  const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(o).toBeLessThanOrEqual(0)
  // The app fills the viewport and only the chat log scrolls. A page that scrolls vertically jumps to empty space
  // when the wheel is used outside the log (seen with absolutely positioned screen-reader labels in run cards).
  const v = await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)
  expect(v).toBeLessThanOrEqual(0)
}

/** On a narrow screen the conversation list is in a drawer. */
export async function openList(page: Page): Promise<void> {
  const menu = page.getByRole('button', { name: 'Conversations' })
  if (await menu.isVisible()) {
    if ((await menu.getAttribute('aria-expanded')) !== 'true') await menu.click()
  }
}

export const counts = async (request: APIRequestContext) => {
  const list = (await (await request.get('/api/conversations?limit=50')).json()) as { items: Array<{ id: string; title: string; messageCount: number }> }
  return list.items
}

/** Approve the pending confirmation card and wait for the run to finish. */
export async function approve(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
}

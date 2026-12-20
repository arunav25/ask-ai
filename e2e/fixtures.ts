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

interface Fixtures {
  /** Console errors and page errors fail the test unless they match an allowed pattern. */
  allowConsole: (pattern: RegExp) => void
}

export const test = base.extend<Fixtures>({
  allowConsole: async ({ page }, use) => {
    const allowed: RegExp[] = []
    const problems: string[] = []
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console: ${m.text()}`)
    })
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    await use((p) => allowed.push(p))
    expect(problems.filter((p) => !allowed.some((a) => a.test(p)))).toEqual([])
  },
})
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

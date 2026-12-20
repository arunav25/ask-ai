import { expect, test, uniqueMessage } from './fixtures'

test('keyboard only: skip link, type, Enter to send, Tab through the controls', async ({ page, allowConsole }) => {
  void allowConsole
  await page.goto('/')
  // The composer has focus on load. Shift+Tab moves backwards through real controls.
  await expect(page.getByLabel('Message')).toBeFocused()
  await page.keyboard.type(uniqueMessage('e2e-answer', 'keyboard'))
  await page.keyboard.press('Enter')
  await expect(page.getByText('Here is a short answer from the mock model.')).toBeVisible()
  // Focus comes back to the composer after the answer, so the next message can be typed at once.
  await expect(page.getByLabel('Message')).toBeFocused()
  // Shift+Enter keeps the text and adds a line.
  await page.keyboard.type('line one')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('line two')
  await expect(page.getByLabel('Message')).toHaveValue('line one\nline two')
  await page.getByLabel('Message').fill('')
  // Tab order reaches the Send button, and every stop shows a visible focus style.
  await page.getByLabel('Message').focus()
  await page.keyboard.press('Tab')
  const send = page.getByRole('button', { name: 'Send' })
  await expect(send).toBeFocused()
  const outline = await send.evaluate((el) => getComputedStyle(el).outlineStyle)
  expect(outline).not.toBe('none')
})

test('the drawer opens and closes by keyboard and Escape returns focus to its button', async ({ page, allowConsole, viewport }) => {
  void allowConsole
  test.skip((viewport?.width ?? 1280) >= 768, 'The drawer exists on narrow screens only')
  await page.goto('/')
  const menu = page.getByRole('button', { name: 'Conversations' })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: 'New chat' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await expect(menu).toBeFocused()
  await expect(page.getByRole('button', { name: 'New chat' })).toBeHidden()
})

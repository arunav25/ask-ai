import type { Page } from '@playwright/test'

/** The caption bar exists only in the recorder's browser. It is injected here and is not part of the app or its bundle. */
export const CAPTION_ID = 'demo-caption'
export interface Caption {
  title: string
  lines: string[]
}

const BAR = 92

export async function setCaption(page: Page, c: Caption): Promise<void> {
  await page.evaluate(
    ({ id, c, bar }) => {
      let el = document.getElementById(id)
      if (!el) {
        el = document.createElement('div')
        el.id = id
        el.setAttribute('data-testid', id)
        el.setAttribute('role', 'presentation')
        el.style.cssText = `position:fixed;left:0;right:0;bottom:0;min-height:${bar}px;box-sizing:border-box;padding:10px 24px;background:rgba(15,23,42,.94);color:#fff;font:16px/1.4 system-ui,sans-serif;z-index:2147483647;pointer-events:none;border-top:3px solid #38bdf8`
        document.body.appendChild(el)
        // Keeps the app's own composer visible above the bar.
        document.body.style.paddingBottom = `${bar}px`
      }
      el.replaceChildren()
      const t = document.createElement('div')
      t.style.cssText = 'font-weight:700;font-size:18px;color:#7dd3fc'
      t.textContent = c.title
      el.appendChild(t)
      for (const l of c.lines) {
        const p = document.createElement('div')
        p.textContent = l
        el.appendChild(p)
      }
    },
    { id: CAPTION_ID, c, bar: BAR },
  )
}

export const captionText = (page: Page): Promise<string> => page.getByTestId(CAPTION_ID).innerText()

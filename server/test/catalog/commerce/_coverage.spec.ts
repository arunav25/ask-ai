import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Every action needs a smoke test (title has "Mnn.Ann" and a success verb) and an invalid-input test ("rejects"). */
const INVALID = /\b(rejects|refuses|needs|cannot|is blocked)\b/

describe('commerce test coverage', () => {
  const text = readdirSync(import.meta.dirname).filter((f) => /^m\d\d\.spec\.ts$/.test(f)).map((f) => readFileSync(join(import.meta.dirname, f), 'utf8')).join('\n')
  const titles = [...text.matchAll(/\bit\('(M\d\d\.A\d\d) ([^']*)'/g)].map((m) => ({ id: m[1] as string, title: m[2] as string }))

  it('M25-M34 have a smoke test and an invalid-input test per action', () => {
    const missing: string[] = []
    for (let m = 25; m <= 34; m++) {
      for (let a = 1; a <= 10; a++) {
        const id = `M${m}.A${String(a).padStart(2, '0')}`
        const mine = titles.filter((t) => t.id === id)
        if (!mine.some((t) => !INVALID.test(t.title))) missing.push(`${id} smoke`)
        if (!mine.some((t) => INVALID.test(t.title))) missing.push(`${id} invalid`)
      }
    }
    expect(missing).toEqual([])
  })
})

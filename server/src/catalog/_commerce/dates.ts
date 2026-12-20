import { addDays, formatDate, parseDate } from '../../domain/policy.js'
import type { Interval } from '../../domain/commerce.js'

export const plusDays = (date: string, n: number): string => formatDate(addDays(parseDate(date), n))

/** Calendar math. The day clamps to the end of a shorter month (Jan 31 + 1 month = Feb 28). */
export function plusInterval(date: string, interval: Interval, count = 1): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const months = interval === 'year' ? 12 * count : count
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate()
  const pad = (v: number, w = 2): string => String(v).padStart(w, '0')
  return `${pad(ny, 4)}-${pad(nm)}-${pad(Math.min(d, last))}`
}

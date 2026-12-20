/** Record text is data. It enters a prompt only through this wrapper. */
export interface UntrustedOptions {
  maxChars?: number
}

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

/** Wraps text in <data> tags. Angle brackets inside are replaced so the text cannot close the tag. */
export function untrusted(text: string, o: UntrustedOptions = {}): string {
  const max = o.maxChars ?? 200
  let s = String(text).normalize('NFKC').replace(CONTROLS, ' ').replace(/</g, '‹').replace(/>/g, '›').replace(/\s+/g, ' ').trim()
  if (s.length > max) s = `${s.slice(0, max)}…`
  return `<data>${s}</data>`
}

export const untrustedLabel = (id: string, label: string): string => `${id}=${untrusted(label, { maxChars: 80 })}`

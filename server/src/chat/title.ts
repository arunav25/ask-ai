import { maskPii } from '../agent/trace.js'

const MAX = 60

/** A short, plain-text conversation title from the first user message. Pure. No model call. */
export function makeTitle(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = (maskPii(text) as string).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > MAX ? `${clean.slice(0, MAX - 1)}…` : clean
}

/** Splits an assistant reply into paragraphs and bullet lists for display. The text itself is never changed. */
export interface Part {
  text: string
  /** A record id such as lead-j4-edge-start, shown in a quieter style. */
  id?: true
}
export type Block = { kind: 'para'; parts: Part[] } | { kind: 'list'; items: Part[][] }

// Record ids start with a known record kind and carry at least one more hyphenated segment.
const ID = /\b(?:lead|contact|task|deal|account|company|ticket|meeting|note|activity|user|u|owner|team|pipeline|stage|campaign|booking|appointment)-[a-z0-9]+(?:-[a-z0-9]+)*\b/gi

export function splitIds(text: string): Part[] {
  const parts: Part[] = []
  let last = 0
  for (const m of text.matchAll(ID)) {
    const at = m.index ?? 0
    if (at > last) parts.push({ text: text.slice(last, at) })
    parts.push({ text: m[0], id: true })
    last = at + m[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

export function formatReply(text: string): Block[] {
  const blocks: Block[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line)
    if (bullet) {
      const prev = blocks[blocks.length - 1]
      const item = splitIds(bullet[1]!)
      if (prev?.kind === 'list') prev.items.push(item)
      else blocks.push({ kind: 'list', items: [item] })
    } else {
      blocks.push({ kind: 'para', parts: splitIds(line) })
    }
  }
  return blocks
}

import { describe, expect, it } from 'vitest'
import { readSse } from '../src/api/sse'

const body = (chunks: string[]): ReadableStream<Uint8Array> => {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x))
      c.close()
    },
  })
}
const all = async (chunks: string[]) => {
  const out = []
  for await (const f of readSse(body(chunks))) out.push(f)
  return out
}

describe('readSse', () => {
  it('parses id, event and data, and skips comments', async () => {
    expect(await all([': open\n\nid: 1\nevent: phase\ndata: {"a":1}\n\n: hb\n\nid: 2\nevent: done\ndata: {"b":2}\n\n'])).toEqual([
      { id: '1', event: 'phase', data: '{"a":1}' },
      { id: '2', event: 'done', data: '{"b":2}' },
    ])
  })

  it('handles frames split across chunks, CRLF and multi-line data', async () => {
    expect(await all(['id: 7\r\nevent: x\r\nda', 'ta: one\r\ndata: two\r\n', '\r\n'])).toEqual([{ id: '7', event: 'x', data: 'one\ntwo' }])
  })

  it('drops an incomplete trailing frame', async () => {
    expect(await all(['id: 1\nevent: x\ndata: 1\n\nid: 2\nevent: x\ndata: 2'])).toHaveLength(1)
  })
})

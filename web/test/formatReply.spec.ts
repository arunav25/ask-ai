import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MessageBody from '../src/components/MessageBody.vue'
import { formatReply, splitIds } from '../src/formatReply'

const reply = [
  'Done. 2 of 2 steps completed.',
  '- Search leads: found 7 results (id lead-j4-edge-start).',
  '- Left out (1): The lead has an active booking. lead-j4-booked-fb, lead-okafor',
  'Ask me to assign them.',
].join('\n')

describe('formatReply', () => {
  it('splits paragraphs and bullet lists without changing the words', () => {
    const blocks = formatReply(reply)
    expect(blocks.map((b) => b.kind)).toEqual(['para', 'list', 'para'])
    const list = blocks[1]
    expect(list?.kind === 'list' && list.items.map((i) => i.map((p) => p.text).join(''))).toEqual([
      'Search leads: found 7 results (id lead-j4-edge-start).',
      'Left out (1): The lead has an active booking. lead-j4-booked-fb, lead-okafor',
    ])
  })

  it('marks record ids but leaves ordinary hyphenated words alone', () => {
    const ids = (t: string): string[] => splitIds(t).filter((p) => p.id).map((p) => p.text)
    expect(ids('assign u-rep-cleo to lead-okafor and contact-c84d2230266c')).toEqual(['u-rep-cleo', 'lead-okafor', 'contact-c84d2230266c'])
    expect(ids('the open-task limit, a follow-up and well-known reps')).toEqual([])
  })

  it('renders an assistant reply as a lead line, a list and id chips, and a user message as plain text', () => {
    const a = mount(MessageBody, { props: { text: reply, role: 'assistant' } })
    expect(a.get('.reply-lead').text()).toBe('Done. 2 of 2 steps completed.')
    expect(a.findAll('.reply-list li')).toHaveLength(2)
    expect(a.findAll('code.rid').map((c) => c.text())).toEqual(['lead-j4-edge-start', 'lead-j4-booked-fb', 'lead-okafor'])
    const u = mount(MessageBody, { props: { text: '- not a list <b>x</b>', role: 'user' } })
    expect(u.find('ul').exists()).toBe(false)
    expect(u.find('b').exists()).toBe(false)
    expect(u.text()).toBe('- not a list <b>x</b>')
  })
})

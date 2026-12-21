import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ConversationList from '../src/components/ConversationList.vue'

const items = [
  { id: 'a', title: 'Plain <b>title</b>', updatedAt: 't', messageCount: 2, status: 'idle' as const },
  { id: 'b', title: 'Second', updatedAt: 't', messageCount: 4, status: 'awaiting_confirmation' as const },
]

describe('ConversationList', () => {
  it('is a labelled nav with buttons, marks the active item and escapes titles', async () => {
    const w = mount(ConversationList, { props: { items, activeId: 'b' } })
    expect(w.get('nav').attributes('aria-label')).toBe('Conversations')
    expect(w.find('b').exists()).toBe(false)
    const buttons = w.findAll('button.conv')
    expect(buttons[1]!.attributes('aria-current')).toBe('page')
    expect(buttons[0]!.attributes('aria-current')).toBeUndefined()
    await buttons[0]!.trigger('click')
    await w.get('.new-chat').trigger('click')
    expect(w.emitted('select')).toEqual([['a']])
    expect(w.emitted('newChat')).toHaveLength(1)
  })

  it('gives each item its full title on hover, since long titles are cut with an ellipsis', () => {
    const long = 'Create a contact named Dana Cole with email dana.cole@example.com'
    const w = mount(ConversationList, { props: { items: [{ ...items[0]!, title: long }], activeId: null } })
    expect(w.get('button.conv').attributes('title')).toBe(long)
    expect(w.get('.conv-title').text()).toBe(long)
  })

  it('shows an empty state', () => {
    expect(mount(ConversationList, { props: { items: [], activeId: null } }).text()).toContain('No conversations yet')
  })
})

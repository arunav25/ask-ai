import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client'
import { useChat } from '../src/state/useChat'
import type { ConversationIdStore } from '../src/storage'

const msg = (id: string, role: 'user' | 'assistant', content: string) => ({ id, role, content, createdAt: 't' })

function memoryStore(initial: string | null = null): ConversationIdStore {
  let v = initial
  return { get: () => v, set: (x) => (v = x), clear: () => (v = null) }
}

const apiMock = vi.hoisted(() => ({ sendChat: vi.fn(), getConversation: vi.fn() }))
vi.mock('../src/api/client', async (orig) => ({ ...(await orig<typeof import('../src/api/client')>()), ...apiMock }))

import ChatView from '../src/components/ChatView.vue'

beforeEach(() => {
  apiMock.sendChat.mockReset()
  apiMock.getConversation.mockReset()
  localStorage.clear()
})

describe('ChatView', () => {
  it('has a labelled input, a send button and an empty state', async () => {
    const w = mount(ChatView)
    await flushPromises()
    expect(w.find('label[for="message"]').exists()).toBe(true)
    expect(w.find('textarea#message').exists()).toBe(true)
    expect(w.find('[role="log"]').exists()).toBe(true)
    expect(w.text()).toContain('No messages yet')
  })

  it('sends on Enter, shows the reply and clears the draft', async () => {
    apiMock.sendChat.mockResolvedValue({ conversationId: 'c1', userMessage: msg('1', 'user', 'hi'), assistantMessage: msg('2', 'assistant', 'hello') })
    const w = mount(ChatView)
    await flushPromises()
    const ta = w.find('textarea')
    await ta.setValue('hi')
    await ta.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(apiMock.sendChat).toHaveBeenCalledWith({ message: 'hi', conversationId: undefined })
    expect(w.text()).toContain('hello')
    expect((ta.element as HTMLTextAreaElement).value).toBe('')
  })

  it('does not send on Shift+Enter', async () => {
    const w = mount(ChatView)
    await flushPromises()
    await w.find('textarea').setValue('hi')
    await w.find('textarea').trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(apiMock.sendChat).not.toHaveBeenCalled()
  })

  it('disables Send while loading', async () => {
    let resolve!: (v: unknown) => void
    apiMock.sendChat.mockReturnValue(new Promise((r) => (resolve = r)))
    const w = mount(ChatView)
    await flushPromises()
    await w.find('textarea').setValue('hi')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    expect(w.text()).toContain('thinking')
    resolve({ conversationId: 'c', userMessage: msg('1', 'user', 'hi'), assistantMessage: msg('2', 'assistant', 'yo') })
    await flushPromises()
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('shows an alert on failure, keeps the draft and retries', async () => {
    apiMock.sendChat.mockRejectedValueOnce(new ApiError('llm_error', 'The model could not answer.', 502))
    const w = mount(ChatView)
    await flushPromises()
    await w.find('textarea').setValue('hi')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role="alert"]').text()).toContain('The model could not answer.')
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('hi')
    apiMock.sendChat.mockResolvedValue({ conversationId: 'c', userMessage: msg('1', 'user', 'hi'), assistantMessage: msg('2', 'assistant', 'ok') })
    await w.find('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(w.find('[role="alert"]').exists()).toBe(false)
    expect(w.text()).toContain('ok')
  })

  it('renders message HTML as text', async () => {
    const evil = '<img src=x onerror=alert(1)>'
    apiMock.sendChat.mockResolvedValue({ conversationId: 'c', userMessage: msg('1', 'user', evil), assistantMessage: msg('2', 'assistant', 'ok') })
    const w = mount(ChatView)
    await flushPromises()
    await w.find('textarea').setValue(evil)
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('img').exists()).toBe(false)
    expect(w.text()).toContain(evil)
  })
})

describe('useChat', () => {
  it('loads history for a stored conversation', async () => {
    apiMock.getConversation.mockResolvedValue({ id: 'c', messages: [msg('1', 'user', 'a')] })
    const chat = useChat(apiMock, memoryStore('c'))
    await chat.load()
    expect(chat.messages.value).toHaveLength(1)
  })

  it('forgets a conversation the server does not know', async () => {
    apiMock.getConversation.mockRejectedValue(new ApiError('not_found', 'x', 404))
    const store = memoryStore('gone')
    const chat = useChat(apiMock, store)
    await chat.load()
    expect(store.get()).toBeNull()
    expect(chat.status.value).toBe('idle')
  })
})

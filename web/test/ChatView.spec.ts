import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client'
import { answerRun, counts, done, fakeApi, msg, source, started } from './fakes'

const api = vi.hoisted(() => ({ current: undefined as unknown as ReturnType<typeof import('./fakes').fakeApi> }))
vi.mock('../src/api/client', async (orig) => {
  const real = await orig<typeof import('../src/api/client')>()
  return {
    ...real,
    streamTurn: (...a: unknown[]) => api.current.streamTurn(...a),
    resumeTurn: (...a: unknown[]) => api.current.resumeTurn(...a),
    getTurn: (...a: unknown[]) => api.current.getTurn(...a),
    listConversations: (...a: unknown[]) => api.current.listConversations(...a),
    getConversation: (...a: unknown[]) => api.current.getConversation(...a),
    approveConfirmation: (...a: unknown[]) => api.current.approveConfirmation(...a),
    declineConfirmation: (...a: unknown[]) => api.current.declineConfirmation(...a),
    getPendingConfirmation: (...a: unknown[]) => api.current.getPendingConfirmation(...a),
  }
})

import ChatView from '../src/components/ChatView.vue'

beforeEach(() => {
  api.current = fakeApi()
  localStorage.clear()
  history.replaceState(null, '', '/')
})

async function type(w: ReturnType<typeof mount>, text: string, key = 'Enter') {
  const ta = w.find('textarea')
  await ta.setValue(text)
  await ta.trigger('keydown', { key })
  await flushPromises()
}

describe('ChatView', () => {
  it('has labelled controls, landmarks and an empty state', async () => {
    const w = mount(ChatView)
    await flushPromises()
    expect(w.find('label[for="message"]').exists()).toBe(true)
    expect(w.find('textarea#message').exists()).toBe(true)
    expect(w.find('[role="log"]').exists()).toBe(true)
    expect(w.find('nav[aria-label="Conversations"]').exists()).toBe(true)
    expect(w.find('main').exists()).toBe(true)
    expect(w.text()).toContain('No messages yet')
  })

  it('sends on Enter with a turn id, shows the reply and clears the draft', async () => {
    api.current.streamTurn.mockReturnValue(source([started(), done('hello')]))
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'hi')
    const body = api.current.streamTurn.mock.calls[0]![0] as { message: string; turnId: string; conversationId?: string }
    expect(body.message).toBe('hi')
    expect(body.turnId).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.conversationId).toBeUndefined()
    expect(w.text()).toContain('hello')
    expect(w.findAll('[data-testid="message"]')).toHaveLength(2)
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('')
  })

  it('does not send on Shift+Enter', async () => {
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'hi', 'Enter')
    api.current.streamTurn.mockClear()
    await w.find('textarea').setValue('hi')
    await w.find('textarea').trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(api.current.streamTurn).not.toHaveBeenCalled()
  })

  it('shows live steps while streaming, disables Send, and announces progress', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    api.current.streamTurn.mockReturnValue(
      (async function* () {
        yield* source([started(), { type: 'phase', phase: 'executing' } as never, { type: 'step', step: { id: 's1', actionId: 'M06.A03', name: 'Search tasks', status: 'running' } } as never])
        await gate
        yield { seq: 9, ...done('ok') } as never
      })(),
    )
    const w = mount(ChatView)
    await flushPromises()
    await w.find('textarea').setValue('hi')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[data-testid="live-step"]').text()).toContain('Search tasks')
    expect(w.find('[data-testid="live-step"]').text()).toContain('Running')
    expect(w.find('[data-testid="announce"]').text()).toContain('Running: Search tasks')
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    release()
    await flushPromises()
    expect(w.find('[data-testid="timeline"]').exists()).toBe(false)
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('shows an alert for a network error, marks the message not delivered, and Retry reuses the turn id', async () => {
    api.current.streamTurn.mockReturnValueOnce(source([new ApiError('network_error', 'Could not reach the server.', 0)]))
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'hi')
    expect(w.find('[role="alert"]').text()).toContain('Could not reach the server.')
    expect(w.text()).toContain('Not delivered')
    const first = api.current.streamTurn.mock.calls[0]![0] as { turnId: string }
    api.current.streamTurn.mockReturnValueOnce(source([started(first.turnId), done('ok')]))
    await w.find('[role="alert"] button').trigger('click')
    await flushPromises()
    expect((api.current.streamTurn.mock.calls[1]![0] as { turnId: string }).turnId).toBe(first.turnId)
    expect(w.find('[role="alert"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="message"]').filter((m) => m.classes('user'))).toHaveLength(1)
    expect(w.text()).not.toContain('Not delivered')
  })

  it('offers no Retry for a validation error', async () => {
    api.current.streamTurn.mockReturnValue(source([new ApiError('validation_error', 'Invalid request body', 400)]))
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'hi')
    expect(w.find('[role="alert"]').text()).toContain('Invalid request body')
    expect(w.find('[role="alert"] button').exists()).toBe(false)
  })

  it('renders message HTML as text', async () => {
    const evil = '<img src=x onerror=alert(1)>'
    api.current.streamTurn.mockReturnValue(source([started('t', 'c1', evil), done('ok')]))
    const w = mount(ChatView)
    await flushPromises()
    await type(w, evil)
    expect(w.find('img').exists()).toBe(false)
    expect(w.text()).toContain(evil)
  })

  it('lists conversations, loads one on click and closes the drawer on Escape', async () => {
    api.current.listConversations.mockResolvedValue({ items: [{ id: 'c1', title: 'First chat', updatedAt: 't', messageCount: 2, status: 'idle' }, { id: 'c2', title: '', updatedAt: 't', messageCount: 2, status: 'awaiting_confirmation' }] })
    api.current.getConversation.mockResolvedValue({ id: 'c2', messages: [msg('1', 'user', 'older question')] })
    const w = mount(ChatView, { attachTo: document.body })
    await flushPromises()
    const items = w.findAll('.conv')
    expect(items[0]!.text()).toBe('First chat')
    expect(items[1]!.text()).toContain('Untitled chat')
    expect(items[1]!.text()).toContain('Needs approval')
    await items[1]!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('older question')
    expect(w.findAll('.conv')[1]!.attributes('aria-current')).toBe('page')

    const menu = w.find('button.menu')
    await menu.trigger('click')
    expect(menu.attributes('aria-expanded')).toBe('true')
    await w.find('.app').trigger('keydown', { key: 'Escape' })
    expect(menu.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(menu.element)
    w.unmount()
  })

  it('starts a new chat without a conversation id', async () => {
    localStorage.setItem('askai.conversationId', 'c1')
    api.current.getConversation.mockResolvedValue({ id: 'c1', messages: [msg('1', 'user', 'old')] })
    const w = mount(ChatView)
    await flushPromises()
    expect(w.text()).toContain('old')
    await w.find('.new-chat').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('No messages yet')
    api.current.streamTurn.mockReturnValue(source([started(), done()]))
    await type(w, 'again')
    expect((api.current.streamTurn.mock.calls[0]![0] as { conversationId?: string }).conversationId).toBeUndefined()
  })
})

describe('ChatView confirmation', () => {
  const confirmation = { id: 'k1', token: 't'.repeat(43), status: 'pending', operation: 'Cancel task: 6 records', reasons: ['bulk'], count: 6, examples: [], unknownScope: false, expiresAt: 'x' }
  const held = { status: 'awaiting_confirmation', confirmation: { ...confirmation, token: undefined }, steps: [], counts: { ...counts, awaiting: 6 }, traceId: 't' }
  const sendHeld = async () => {
    api.current.streamTurn.mockReturnValue(source([started('t', 'c1', 'cancel'), done('Nothing was changed yet.', held as never)]))
    api.current.getPendingConfirmation.mockResolvedValue(confirmation)
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'cancel')
    return w
  }

  it('gets the token from the restore route, approves once on a double click, and shows the result', async () => {
    let resolve!: (v: unknown) => void
    api.current.approveConfirmation.mockReturnValue(new Promise((r) => (resolve = r)))
    const w = await sendHeld()
    const approve = w.find('button.approve')
    await approve.trigger('click')
    await approve.trigger('click')
    expect(api.current.approveConfirmation).toHaveBeenCalledTimes(1)
    expect(api.current.approveConfirmation).toHaveBeenCalledWith({ id: 'k1', token: confirmation.token, conversationId: 'c1' })
    resolve({ run: { status: 'completed', steps: [], counts, traceId: 'u' }, assistantMessage: msg('3', 'assistant', 'Done. 6 of 6 steps completed.') })
    await flushPromises()
    expect(w.text()).toContain('Done. 6 of 6 steps completed.')
    expect(w.find('button.approve').exists()).toBe(false)
  })

  it('declines and tells the user nothing changed', async () => {
    api.current.declineConfirmation.mockResolvedValue({ run: { status: 'declined', steps: [], counts, traceId: 'u' }, assistantMessage: msg('3', 'assistant', 'Nothing was changed.') })
    const w = await sendHeld()
    await w.find('button.decline').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('Declined. Nothing was changed.')
  })

  it('shows a stale message, drops the buttons and can fetch the current preview', async () => {
    api.current.approveConfirmation.mockRejectedValue(new ApiError('stale_confirmation', 'The plan changed after this preview.', 409))
    const w = await sendHeld()
    await w.find('button.approve').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="confirmation-status"]').text()).toContain('The plan changed after this preview.')
    expect(w.find('button.approve').exists()).toBe(false)
    api.current.getPendingConfirmation.mockResolvedValue({ ...confirmation, id: 'k2', token: 'n'.repeat(43) })
    await w.find('[data-testid="confirmation-status"] button').trigger('click')
    await flushPromises()
    expect(w.find('button.approve').exists()).toBe(true)
  })

  it('keeps the card actionable after a network error on approve', async () => {
    api.current.approveConfirmation.mockRejectedValueOnce(new ApiError('network_error', 'Could not reach the server.', 0))
    const w = await sendHeld()
    await w.find('button.approve').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="confirmation-status"]').text()).toContain('Nothing was confirmed')
    expect(w.find('button.approve').exists()).toBe(true)
  })

  it('restores a pending card from stored history after a reload', async () => {
    history.replaceState(null, '', '#c=c1')
    api.current.getConversation.mockResolvedValue({
      id: 'c1',
      messages: [msg('1', 'user', 'cancel'), { ...msg('2', 'assistant', 'Nothing was changed yet.'), run: held }],
    })
    api.current.getPendingConfirmation.mockResolvedValue(confirmation)
    const w = mount(ChatView)
    await flushPromises()
    expect(w.find('[data-testid="confirmation"]').exists()).toBe(true)
    expect(w.find('button.approve').exists()).toBe(true)
  })

  it('shows an old card as read only when it is no longer pending', async () => {
    history.replaceState(null, '', '#c=c1')
    api.current.getConversation.mockResolvedValue({ id: 'c1', messages: [msg('1', 'user', 'cancel'), { ...msg('2', 'assistant', 'Nothing was changed yet.'), run: held }] })
    api.current.getPendingConfirmation.mockResolvedValue(null)
    const w = mount(ChatView)
    await flushPromises()
    expect(w.find('button.approve').exists()).toBe(false)
    expect(w.find('[data-testid="confirmation-status"]').text()).toContain('already decided or has expired')
  })
})

describe('ChatView partial result', () => {
  it('shows the banner and prefills the composer on Ask again', async () => {
    const run = {
      status: 'partial',
      traceId: 't',
      counts: { ...counts, succeeded: 1, failed: 1 },
      steps: [
        { id: 's1', actionId: 'M06.A03', name: 'Search tasks', status: 'succeeded', verified: 'not_available' },
        { id: 's2', actionId: 'M06.A02', name: 'Get task details', status: 'failed', verified: 'not_available', reason: 'Task not found.' },
      ],
    }
    api.current.streamTurn.mockReturnValue(source([started('t', 'c1', 'do both'), done('Partly done.', run as never)]))
    const w = mount(ChatView)
    await flushPromises()
    await type(w, 'do both')
    expect(w.find('[data-testid="partial"]').text()).toContain('Task not found.')
    expect(w.find('[data-testid="counts"]').text()).toBe('1 done, 1 failed, 0 not run, 0 pending')
    await w.find('[data-testid="partial"] button').trigger('click')
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('do both')
    expect(answerRun().status).toBe('answered')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/client'
import { useChat } from '../src/state/useChat'
import { done, dropped, fakeApi, instant, memoryStore, msg, source, started } from './fakes'

const step = (status: string, id = 's1') => ({ type: 'step', step: { id, actionId: 'M06.A03', name: 'Search tasks', status } }) as never

describe('useChat turn state machine', () => {
  it('moves idle -> streaming -> done and clears the live steps', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValue(source([started(), step('running'), step('succeeded'), done()]))
    const chat = useChat(api, memoryStore(), instant)
    const p = chat.send('hi')
    expect(chat.turn.value.phase).toBe('sending')
    await p
    expect(chat.turn.value.phase).toBe('done')
    expect(chat.liveSteps.value).toEqual([])
    expect(chat.messages.value.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(chat.activeId.value).toBe('c1')
  })

  it('updates one row per step id in place', async () => {
    const api = fakeApi()
    const check = (): void => expect(chat.liveSteps.value.map((s) => `${s.id}:${s.status}`)).toEqual(['s1:succeeded', 's2:running'])
    api.streamTurn.mockReturnValue(
      (async function* () {
        yield* source([started(), step('running'), step('succeeded'), step('running', 's2')])
        check()
        yield { seq: 9, ...done() } as never
      })(),
    )
    const chat = useChat(api, memoryStore(), instant)
    await chat.send('hi')
  })

  it('sends only once for a double submit', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValue(source([started(), done()]))
    const chat = useChat(api, memoryStore(), instant)
    await Promise.all([chat.send('hi'), chat.send('hi')])
    expect(api.streamTurn).toHaveBeenCalledTimes(1)
  })

  it('resumes from the last event id after a drop and never re-posts', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValue(source([started(), step('running'), dropped()]))
    api.resumeTurn.mockReturnValue(source([step('succeeded'), done()], 3))
    const chat = useChat(api, memoryStore(), instant)
    await chat.send('hi')
    expect(api.resumeTurn).toHaveBeenCalledTimes(1)
    expect(api.resumeTurn.mock.calls[0]!.slice(1, 2)).toEqual([2])
    expect(api.streamTurn).toHaveBeenCalledTimes(1)
    expect(chat.turn.value.phase).toBe('done')
    expect(chat.messages.value).toHaveLength(2)
  })

  it('gives up after three resume attempts and offers a status check', async () => {
    const api = fakeApi()
    api.resumeTurn.mockImplementation(() => source([dropped()]))
    const again = useChat(api, memoryStore(), instant)
    api.streamTurn.mockReturnValue(source([started(), dropped()]))
    await again.send('hi')
    expect(api.resumeTurn).toHaveBeenCalledTimes(3)
    expect(again.turn.value.phase).toBe('dropped')
  })

  it('checkStatus reloads stored history when the turn finished while the client was away', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValue(source([started(), dropped()]))
    api.resumeTurn.mockImplementation(() => source([dropped()]))
    const chat = useChat(api, memoryStore(), instant)
    await chat.send('hi')
    api.getTurn.mockResolvedValue({ turnId: 't', conversationId: 'c1', status: 'done', userMessageId: 'u1', assistantMessageId: 'a1' })
    api.getConversation.mockResolvedValue({ id: 'c1', messages: [msg('u1', 'user', 'hi'), msg('a1', 'assistant', 'stored answer')] })
    await chat.checkStatus()
    expect(chat.turn.value.phase).toBe('done')
    expect(chat.messages.value.map((m) => m.content)).toEqual(['hi', 'stored answer'])
    expect(api.streamTurn).toHaveBeenCalledTimes(1)
  })

  it('checkStatus on an interrupted turn does not offer a blind retry', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValue(source([started(), dropped()]))
    api.resumeTurn.mockImplementation(() => source([dropped()]))
    const chat = useChat(api, memoryStore(), instant)
    await chat.send('hi')
    api.getTurn.mockResolvedValue({ turnId: 't', conversationId: 'c1', status: 'interrupted', userMessageId: 'u1', assistantMessageId: null })
    await chat.checkStatus()
    expect(chat.turn.value.phase).toBe('error')
    expect(chat.turn.value.error?.retryable).toBe(false)
  })

  it('retries a provider failure under the same turn id', async () => {
    const api = fakeApi()
    api.streamTurn.mockReturnValueOnce(source([started(), { type: 'error', code: 'llm_error', message: 'The model could not answer.', retryable: true } as never]))
    const chat = useChat(api, memoryStore(), instant)
    await chat.send('hi')
    expect(chat.turn.value.error).toMatchObject({ code: 'llm_error', retryable: true })
    api.streamTurn.mockReturnValueOnce(source([started(), done()]))
    await chat.retry()
    const ids = api.streamTurn.mock.calls.map((c) => (c[0] as { turnId: string }).turnId)
    expect(ids[0]).toBe(ids[1])
    expect(chat.turn.value.phase).toBe('done')
    expect(chat.messages.value.filter((m) => m.role === 'user')).toHaveLength(1)
  })

  it('ignores events of a stream after the user switched conversation', async () => {
    const api = fakeApi()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    api.streamTurn.mockReturnValue(
      (async function* () {
        yield* source([started()])
        await gate
        yield { seq: 5, ...done('late') } as never
      })(),
    )
    api.getConversation.mockResolvedValue({ id: 'c2', messages: [msg('x', 'user', 'other chat')] })
    const chat = useChat(api, memoryStore(), instant)
    const p = chat.send('hi')
    await vi.waitFor(() => expect(chat.activeId.value).toBe('c1'))
    await chat.select('c2')
    release()
    await p
    expect(chat.messages.value.map((m) => m.content)).toEqual(['other chat'])
  })

  it('forgets a stored conversation the server does not know', async () => {
    const api = fakeApi()
    api.getConversation.mockRejectedValue(new ApiError('not_found', 'x', 404))
    const store = memoryStore('gone')
    const chat = useChat(api, store, instant)
    await chat.load()
    expect(store.get()).toBeNull()
    expect(chat.status.value).toBe('idle')
  })
})

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useChat } from '../state/useChat'
import ConversationList from './ConversationList.vue'
import MessageBody from './MessageBody.vue'
import RunCard from './RunCard.vue'
import RunTimeline from './RunTimeline.vue'

const chat = useChat()
const { conversations, activeId, messages, runs, turn, liveSteps, phaseText, busy, error, decisions, retries } = chat
const draft = ref('')
const input = ref<HTMLTextAreaElement | null>(null)
const log = ref<HTMLElement | null>(null)
const menuButton = ref<HTMLButtonElement | null>(null)
const drawer = ref(false)

onMounted(async () => {
  await chat.load()
  input.value?.focus()
})

const lastAssistantId = computed(() => [...messages.value].reverse().find((m) => m.role === 'assistant')?.id)
const notDelivered = (id: string): boolean => id.startsWith('local-') && turn.value.phase === 'error'
/** Short text for the screen reader live region. Progress only, never model text. */
const announcement = computed(() => {
  if (turn.value.phase === 'streaming' || turn.value.phase === 'sending') {
    const running = liveSteps.value.find((s) => s.status === 'running')
    return running ? `Running: ${running.name}` : phaseText.value
  }
  if (turn.value.phase === 'done') return 'Answer received.'
  return ''
})
const showRetry = computed(() => turn.value.phase === 'dropped' || (turn.value.phase === 'error' && turn.value.error?.retryable === true))

/** A card that waits for approval keeps focus, so the next Tab reaches Approve. */
const cardHasFocus = computed(() => {
  const r = lastAssistantId.value ? runs.value[lastAssistantId.value] : undefined
  return r?.status === 'awaiting_confirmation' && !!r.confirmation?.token
})

async function refocus(): Promise<void> {
  await nextTick()
  if (log.value) log.value.scrollTop = log.value.scrollHeight
  if (!cardHasFocus.value) input.value?.focus()
}

async function submit(): Promise<void> {
  const text = draft.value
  if (!text.trim() || busy.value) return
  draft.value = ''
  await chat.send(text)
  await refocus()
}

async function onChoose(label: string): Promise<void> {
  await chat.send(label)
  await refocus()
}

async function onRetry(): Promise<void> {
  if (turn.value.phase === 'dropped') await chat.checkStatus()
  else await chat.retry()
  await refocus()
}

async function onDecide(id: string, action: 'approve' | 'decline'): Promise<void> {
  await chat.decide(id, action)
  await refocus()
}

async function onRetryFailed(id: string): Promise<void> {
  await chat.retryFailed(id)
  await refocus()
}

function onAskAgain(messageId: string): void {
  const i = messages.value.findIndex((m) => m.id === messageId)
  const prev = messages.value.slice(0, i).reverse().find((m) => m.role === 'user')
  if (prev) draft.value = prev.content
  input.value?.focus()
}

async function pick(id: string): Promise<void> {
  closeDrawer(false)
  await chat.select(id)
  await refocus()
}

async function onNew(): Promise<void> {
  closeDrawer(false)
  chat.newChat()
  draft.value = ''
  await refocus()
}

function openDrawer(): void {
  drawer.value = true
  void nextTick(() => document.querySelector<HTMLElement>('#sidebar button')?.focus())
}
function closeDrawer(returnFocus = true): void {
  if (!drawer.value) return
  drawer.value = false
  if (returnFocus) void nextTick(() => menuButton.value?.focus())
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void submit()
  }
}
</script>

<template>
  <div class="app" @keydown.esc="closeDrawer()">
    <a class="skip" href="#message">Skip to message box</a>
    <header class="topbar">
      <button ref="menuButton" type="button" class="menu secondary" aria-controls="sidebar" :aria-expanded="drawer" @click="drawer ? closeDrawer() : openDrawer()">Conversations</button>
      <h1><span class="logo" aria-hidden="true">✦</span>Ask AI</h1>
      <a class="bench-link" href="#/benchmarks">Benchmarks</a>
    </header>
    <div v-if="drawer" class="backdrop" aria-hidden="true" @click="closeDrawer()"></div>
    <aside id="sidebar" class="sidebar" :class="{ open: drawer }">
      <ConversationList :items="conversations" :active-id="activeId" @select="pick" @new-chat="onNew" />
    </aside>
    <main class="chat">
      <section ref="log" class="log" tabindex="0" aria-label="Chat history">
        <div role="log" aria-label="Conversation" aria-relevant="additions">
          <p v-if="messages.length === 0" class="empty">No messages yet. Type a message below to start.</p>
          <div v-for="m in messages" :key="m.id" class="msg" :class="m.role" data-testid="message">
            <span class="who"><span v-if="m.role !== 'user'" class="avatar" aria-hidden="true">AI</span>{{ m.role === 'user' ? 'You' : 'Ask AI' }}</span>
            <div class="bubble"><MessageBody :text="m.content" :role="m.role" /></div>
            <p v-if="notDelivered(m.id)" class="not-delivered">Not delivered</p>
            <RunCard
              v-if="runs[m.id]"
              :run="runs[m.id]!"
              :latest="m.id === lastAssistantId"
              :disabled="busy"
              :decision="runs[m.id]!.confirmation ? decisions[runs[m.id]!.confirmation!.id] : undefined"
              @choose="onChoose"
              @approve="onDecide(m.id, 'approve')"
              @decline="onDecide(m.id, 'decline')"
              @refresh="chat.refresh"
              :retry="retries[m.id]"
              @retry-failed="onRetryFailed(m.id)"
              @ask-again="onAskAgain(m.id)"
            />
          </div>
        </div>
        <RunTimeline v-if="busy" :steps="liveSteps" :phase="phaseText" />
      </section>
      <p class="sr-only" role="status" data-testid="announce">{{ announcement }}</p>
      <div v-if="error && !busy" class="error" role="alert" data-testid="error">
        <span>{{ error.message }}<template v-if="turn.phase === 'error' && !showRetry"> Nothing was sent again.</template></span>
        <button v-if="showRetry" type="button" @click="onRetry">{{ turn.phase === 'dropped' ? 'Check the result' : 'Retry' }}</button>
        <button v-else-if="!turn.error" type="button" @click="chat.load()">Try again</button>
      </div>
      <form class="composer" @submit.prevent="submit">
        <label for="message" class="sr-only">Message</label>
        <textarea id="message" ref="input" v-model="draft" rows="2" placeholder="Ask about your leads, contacts or tasks…" @keydown="onKeydown"></textarea>
        <button type="submit" :disabled="busy" :aria-busy="busy">Send</button>
      </form>
    </main>
  </div>
</template>

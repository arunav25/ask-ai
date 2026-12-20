<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { useChat } from '../state/useChat'
import RunCard from './RunCard.vue'

const { messages, runs, status, error, decisions, load, send, retry, decide, refresh } = useChat()
const draft = ref('')
const input = ref<HTMLTextAreaElement | null>(null)
const log = ref<HTMLElement | null>(null)

onMounted(async () => {
  await load()
  input.value?.focus()
})

async function refocus(): Promise<void> {
  await nextTick()
  if (log.value) log.value.scrollTop = log.value.scrollHeight
  input.value?.focus()
}

async function submit(): Promise<void> {
  const text = draft.value
  if (!text.trim() || status.value === 'loading') return
  draft.value = ''
  await send(text)
  if (status.value === 'error') draft.value = text
  await refocus()
}

async function onChoose(label: string): Promise<void> {
  await send(label)
  await refocus()
}

async function onRetry(): Promise<void> {
  await retry()
  await refocus()
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void submit()
  }
}
</script>

<template>
  <main class="chat">
    <h1>Ask AI</h1>
    <div ref="log" class="log" role="log" aria-live="polite" aria-label="Conversation">
      <p v-if="messages.length === 0" class="empty">No messages yet. Type a message below to start.</p>
      <div v-for="m in messages" :key="m.id" class="msg" :class="m.role" data-testid="message">
        <span class="who">{{ m.role === 'user' ? 'You' : 'Ask AI' }}</span>
        <p>{{ m.content }}</p>
        <RunCard
          v-if="runs[m.id]"
          :run="runs[m.id]!"
          :disabled="status === 'loading'"
          :decision="runs[m.id]!.confirmation ? decisions[runs[m.id]!.confirmation!.id] : undefined"
          @choose="onChoose"
          @approve="decide(m.id, 'approve')"
          @decline="decide(m.id, 'decline')"
          @refresh="refresh"
        />
      </div>
      <p v-if="status === 'loading'" class="loading" role="status">Ask AI is thinking...</p>
    </div>
    <div v-if="status === 'error' && error" class="error" role="alert">
      <span>{{ error.message }}</span>
      <button type="button" @click="onRetry">Retry</button>
    </div>
    <form class="composer" @submit.prevent="submit">
      <label for="message">Message</label>
      <textarea id="message" ref="input" v-model="draft" rows="2" @keydown="onKeydown"></textarea>
      <button type="submit" :disabled="status === 'loading'" :aria-busy="status === 'loading'">Send</button>
    </form>
  </main>
</template>

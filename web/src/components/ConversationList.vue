<script setup lang="ts">
import type { ConversationSummary } from '../api/client'

defineProps<{ items: ConversationSummary[]; activeId: string | null }>()
defineEmits<{ select: [id: string]; newChat: [] }>()
</script>

<template>
  <nav class="sidebar-nav" aria-label="Conversations">
    <button type="button" class="new-chat" @click="$emit('newChat')">New chat</button>
    <p v-if="items.length === 0" class="empty">No conversations yet.</p>
    <ul v-else class="conv-list">
      <li v-for="c in items" :key="c.id">
        <button type="button" class="conv" :aria-current="c.id === activeId ? 'page' : undefined" @click="$emit('select', c.id)">
          <span class="conv-title">{{ c.title || 'Untitled chat' }}</span>
          <span v-if="c.status === 'awaiting_confirmation'" class="badge">Needs approval</span>
        </button>
      </li>
    </ul>
  </nav>
</template>

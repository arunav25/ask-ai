<script setup lang="ts">
import { computed } from 'vue'
import { formatReply } from '../formatReply'

const props = defineProps<{ text: string; role: string }>()
const blocks = computed(() => (props.role === 'assistant' ? formatReply(props.text) : null))
</script>

<template>
  <div v-if="blocks" class="reply">
    <template v-for="(b, i) in blocks" :key="i">
      <ul v-if="b.kind === 'list'" class="reply-list">
        <li v-for="(item, j) in b.items" :key="j">
          <template v-for="(p, k) in item" :key="k"><code v-if="p.id" class="rid">{{ p.text }}</code><template v-else>{{ p.text }}</template></template>
        </li>
      </ul>
      <p v-else :class="{ 'reply-lead': i === 0 }">
        <template v-for="(p, k) in b.parts" :key="k"><code v-if="p.id" class="rid">{{ p.text }}</code><template v-else>{{ p.text }}</template></template>
      </p>
    </template>
  </div>
  <p v-else class="plain">{{ text }}</p>
</template>

<script setup lang="ts">
import type { LiveStep } from '../state/useChat'

defineProps<{ steps: LiveStep[]; phase: string }>()

const LABEL: Record<string, string> = {
  running: 'Running',
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  blocked: 'Not run',
  needs_input: 'Needs your answer',
  awaiting_confirmation: 'Waiting for your approval',
  declined: 'Declined',
}
</script>

<template>
  <section class="timeline" data-testid="timeline" aria-label="Progress">
    <p class="timeline-phase">{{ phase }}...</p>
    <ol v-if="steps.length" class="steps">
      <li v-for="s in steps" :key="s.id" :class="['step', s.status]" data-testid="live-step">
        <span class="step-name">{{ s.name }}</span>
        <span class="step-status">{{ LABEL[s.status] ?? s.status }}</span>
        <span v-if="s.reason" class="step-reason">{{ s.reason }}</span>
      </li>
    </ol>
  </section>
</template>

<script setup lang="ts">
import type { Run, StepStatus } from '../api/client'

defineProps<{ run: Run; disabled?: boolean }>()
defineEmits<{ choose: [label: string] }>()

// Text labels carry the meaning. The mark is decoration.
const LABEL: Record<StepStatus, string> = {
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  blocked: 'Not run',
  needs_input: 'Needs your answer',
}
const MARK: Record<StepStatus, string> = { succeeded: '✓', failed: '✗', skipped: '–', blocked: '–', needs_input: '?' }
const VERIFIED = { yes: 'verified by a separate read', no: 'not verified', not_available: '' } as const
</script>

<template>
  <section v-if="run.steps.length || run.clarification" class="run" data-testid="run" :aria-label="`Steps (${run.status})`">
    <ol v-if="run.steps.length" class="steps">
      <li v-for="s in run.steps" :key="s.id" :class="['step', s.status]" data-testid="step">
        <span aria-hidden="true">{{ MARK[s.status] }}</span>
        <span class="step-name">{{ s.name }}</span>
        <span class="step-status">{{ LABEL[s.status] }}<template v-if="VERIFIED[s.verified]"> · {{ VERIFIED[s.verified] }}</template></span>
        <span v-if="s.reason" class="step-reason">{{ s.reason }}</span>
        <details v-if="s.summary" class="step-details">
          <summary>Details</summary>
          <dl>
            <template v-for="(v, k) in s.summary" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
          </dl>
        </details>
      </li>
    </ol>
    <div v-if="run.clarification?.options?.length" class="options" role="group" aria-label="Choose one">
      <button v-for="o in run.clarification.options" :key="o.id" type="button" :disabled="disabled" @click="$emit('choose', o.label)">{{ o.label }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Run, StepStatus } from '../api/client'
import type { Decision } from '../state/useChat'

const props = defineProps<{ run: Run; disabled?: boolean; decision?: Decision }>()
defineEmits<{ choose: [label: string]; approve: []; decline: []; refresh: [] }>()

// Text labels carry the meaning. The mark is decoration.
const LABEL: Record<StepStatus, string> = {
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  blocked: 'Not run',
  needs_input: 'Needs your answer',
  awaiting_confirmation: 'Waiting for your approval',
  declined: 'Declined',
}
const MARK: Record<StepStatus, string> = { succeeded: '✓', failed: '✗', skipped: '–', blocked: '–', needs_input: '?', awaiting_confirmation: '…', declined: '–' }
const VERIFIED = { yes: 'verified by a separate read', no: 'not verified', not_available: '' } as const
const REASON: Record<string, string> = { destructive: 'deletes or cancels records', external: 'is visible outside the workspace', bulk: 'changes many records', unknown_scope: 'may change more records than it can list' }

const conf = computed(() => props.run.confirmation)
const live = computed(() => !!conf.value && props.run.status === 'awaiting_confirmation' && !['approved', 'declined', 'stale'].includes(props.decision?.state ?? ''))
const working = computed(() => props.decision?.state === 'working')
const outcome = computed(() => {
  const d = props.decision
  if (d?.state === 'approved') return 'Approved. The result is below.'
  if (d?.state === 'declined') return 'Declined. Nothing was changed.'
  if (d?.state === 'stale') return `${d.message ?? 'This preview is out of date.'} Nothing was changed.`
  if (d?.state === 'error') return d.message
  return ''
})
const showTable = computed(() => props.run.steps.some((s) => s.targets?.length) && props.run.status !== 'awaiting_confirmation')
</script>

<template>
  <section v-if="run.steps.length || run.clarification || conf" class="run" data-testid="run" :aria-label="`Steps (${run.status})`">
    <div v-if="conf && run.status === 'awaiting_confirmation'" class="confirm" data-testid="confirmation" role="group" aria-label="Confirm this change">
      <p class="confirm-title">
        <strong>{{ conf.operation }}</strong>
      </p>
      <p class="confirm-count" data-testid="confirmation-count">{{ conf.count }} record{{ conf.count === 1 ? '' : 's' }} will change. Nothing has changed yet.</p>
      <ul class="confirm-reasons">
        <li v-for="r in conf.reasons" :key="r">This {{ REASON[r] ?? r }}.</li>
      </ul>
      <details v-if="conf.examples.length" class="confirm-examples">
        <summary>Show examples ({{ conf.examples.length }} of {{ conf.count }})</summary>
        <ul>
          <li v-for="e in conf.examples" :key="e.id">{{ e.label }}</li>
        </ul>
      </details>
      <div v-if="live" class="confirm-actions">
        <button type="button" class="approve" :disabled="working" :aria-busy="working" @click="$emit('approve')">Approve</button>
        <button type="button" class="decline" :disabled="working" @click="$emit('decline')">Decline</button>
      </div>
      <p class="confirm-status" role="status" aria-live="polite" data-testid="confirmation-status">
        {{ working ? 'Working...' : outcome }}
        <button v-if="decision?.state === 'stale'" type="button" @click="$emit('refresh')">Show the current preview</button>
      </p>
    </div>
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
    <table v-if="showTable" class="items" data-testid="items">
      <caption>Result for each record</caption>
      <thead>
        <tr><th scope="col">Record</th><th scope="col">Action</th><th scope="col">Result</th></tr>
      </thead>
      <tbody>
        <tr v-for="s in run.steps.filter((x) => x.targets?.length)" :key="s.id">
          <td>{{ s.targets!.map((t) => t.slice(t.indexOf(':') + 1)).join(', ') }}</td>
          <td>{{ s.name }}</td>
          <td>{{ LABEL[s.status] }}<template v-if="s.reason"> · {{ s.reason }}</template></td>
        </tr>
      </tbody>
    </table>
    <div v-if="run.clarification?.options?.length" class="options" role="group" aria-label="Choose one">
      <button v-for="o in run.clarification.options" :key="o.id" type="button" :disabled="disabled" @click="$emit('choose', o.label)">{{ o.label }}</button>
    </div>
  </section>
</template>

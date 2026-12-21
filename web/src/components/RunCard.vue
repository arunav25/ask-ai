<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import type { Run, StepStatus } from '../api/client'
import type { Decision, Retry } from '../state/useChat'
import ResultTable from './ResultTable.vue'

const props = defineProps<{ run: Run; disabled?: boolean; decision?: Decision; retry?: Retry; /** The card belongs to the newest message, so it may take focus. */ latest?: boolean }>()
defineEmits<{ choose: [label: string]; approve: []; decline: []; refresh: []; askAgain: []; retryFailed: [] }>()

// Text labels carry the meaning. The mark is decoration.
const LABEL: Record<StepStatus, string> = {
  succeeded: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  blocked: 'Not run',
  needs_input: 'Needs your answer',
  awaiting_confirmation: 'Waiting for your approval',
  declined: 'Declined',
  cancelled: 'Not run (stopped)',
}
const MARK: Record<StepStatus, string> = { succeeded: '✓', failed: '✗', skipped: '–', blocked: '–', needs_input: '?', awaiting_confirmation: '…', declined: '–', cancelled: '–' }
const VERIFIED = { yes: 'verified by a separate read', no: 'not verified', not_available: '' } as const
const REASON: Record<string, string> = { destructive: 'deletes or cancels records', external: 'is visible outside the workspace', bulk: 'changes many records', unknown_scope: 'may change more records than it can list' }

const conf = computed(() => props.run.confirmation)
const awaiting = computed(() => !!conf.value && props.run.status === 'awaiting_confirmation')
// Only a card with a token can be decided. A stored card that is no longer pending has none.
const live = computed(() => awaiting.value && !!conf.value?.token && !['approved', 'declined', 'stale'].includes(props.decision?.state ?? ''))
const working = computed(() => props.decision?.state === 'working')
const outcome = computed(() => {
  const d = props.decision
  if (d?.state === 'approved') return 'Approved. The result is below.'
  if (d?.state === 'declined') return 'Declined. Nothing was changed.'
  if (d?.state === 'stale') return `${d.message ?? 'This preview is out of date.'} Nothing was changed.`
  if (d?.state === 'error') return d.message
  if (awaiting.value && !conf.value?.token) return 'This request was already decided or has expired.'
  return ''
})
const showTable = computed(() => props.run.steps.some((s) => s.targets?.length) && props.run.status !== 'awaiting_confirmation')
const c = computed(() => props.run.counts)
const countsText = computed(() => {
  const k = c.value
  const stopped = k.cancelled ? `, ${k.cancelled} stopped` : ''
  return `${k.succeeded} done, ${k.failed} failed, ${k.skipped + k.blocked} not run, ${k.pending + (k.awaiting ?? 0)} pending${stopped}`
})
// Only the server says what is safe to repeat. The button needs the run's confirmation and a step it marked retryable.
const retryCount = computed(() => (props.run.confirmationId ? (props.run.counts.retryable ?? 0) : 0))
const retryWorking = computed(() => props.retry?.state === 'working')
const retried = computed(() => props.retry?.state === 'done')
const partial = computed(() => props.run.status === 'partial' || props.run.status === 'failed')
const failed = computed(() => props.run.steps.filter((s) => s.status === 'failed'))
const unconfirmed = computed(() => props.run.steps.filter((s) => s.unconfirmed))

// Long step lists fold after the first few, so the summary and actions stay in view. Folded steps stay in the page.
const FOLD_AFTER = 4
const foldable = computed(() => props.run.steps.length > FOLD_AFTER + 2)
const showAllSteps = ref(false)
const stepsId = useId()

const heading = ref<HTMLElement | null>(null)
const titleId = useId()
// The card takes focus when it becomes actionable, so a keyboard user lands on it.
watch(
  () => live.value && props.latest,
  async (on) => {
    if (!on) return
    await nextTick()
    heading.value?.focus()
  },
  { immediate: true },
)
</script>

<template>
  <section v-if="run.steps.length || run.clarification?.options?.length || conf" class="run" data-testid="run" :aria-label="`Steps (${run.status})`">
    <div v-if="conf && awaiting" class="confirm" data-testid="confirmation" role="group" :aria-labelledby="titleId">
      <p :id="titleId" ref="heading" class="confirm-title" tabindex="-1">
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
      <details v-if="conf.assignments?.length" class="confirm-examples" data-testid="confirmation-assignments">
        <summary>Show the assignment ({{ conf.assignments.length }} leads)</summary>
        <ul>
          <li v-for="a in conf.assignments" :key="a.leadId">{{ a.leadId }} to {{ a.ownerId }}</li>
        </ul>
      </details>
      <div v-if="live" class="confirm-actions">
        <button type="button" class="approve" :disabled="working" :aria-busy="working" @click="$emit('approve')">Approve</button>
        <button type="button" class="decline secondary" :disabled="working" @click="$emit('decline')">Decline</button>
      </div>
      <p class="confirm-status" role="status" aria-live="polite" data-testid="confirmation-status">
        {{ working ? 'Working...' : outcome }}
        <button v-if="decision?.state === 'stale'" type="button" class="secondary" @click="$emit('refresh')">Show the current preview</button>
      </p>
    </div>
    <p v-if="run.steps.length" class="counts" data-testid="counts">{{ countsText }}</p>
    <div v-if="partial && failed.length" class="partial" data-testid="partial" role="group" aria-label="What did not finish">
      <p>
        <strong>{{ run.status === 'partial' ? 'Partly done.' : 'Not done.' }}</strong>
        {{ c.succeeded }} step{{ c.succeeded === 1 ? '' : 's' }} finished and {{ failed.length }} failed. Finished work is not repeated.
      </p>
      <ul>
        <li v-for="s in failed" :key="s.id">{{ s.name }}: {{ s.reason ?? 'No reason was given.' }}</li>
      </ul>
      <ul v-if="run.failures?.length" class="failure-actions" data-testid="failure-actions">
        <li v-for="g in run.failures" :key="g.class + g.reason">{{ g.count }} failed: {{ g.action }}</li>
      </ul>
      <p v-if="unconfirmed.length" data-testid="unconfirmed"><strong>Unconfirmed:</strong> {{ unconfirmed.length }} change{{ unconfirmed.length === 1 ? '' : 's' }} may or may not have been saved. Check the records before asking again.</p>
      <button type="button" class="secondary" :disabled="disabled" @click="$emit('askAgain')">Ask again</button>
    </div>
    <div v-if="retryCount > 0 && !retried" class="retry" data-testid="retry-failed" role="group" aria-label="Retry">
      <button type="button" class="retry-failed" :disabled="disabled || retryWorking" :aria-busy="retryWorking" @click="$emit('retryFailed')">Retry failed ({{ retryCount }})</button>
      <span class="retry-note">Only these steps run again. Finished steps are not repeated.</span>
      <p class="retry-status" role="status" aria-live="polite" data-testid="retry-status">{{ retryWorking ? 'Working...' : (retry?.message ?? '') }}</p>
    </div>
    <ol v-if="run.steps.length" :id="stepsId" class="steps" :class="{ folded: foldable && !showAllSteps }">
      <li v-for="s in run.steps" :key="s.id" :class="['step', s.status]" data-testid="step">
        <span class="mark" aria-hidden="true">{{ MARK[s.status] }}</span>
        <span class="step-name">{{ s.name }}</span>
        <span class="step-status">{{ LABEL[s.status] }}<template v-if="VERIFIED[s.verified]"> · {{ VERIFIED[s.verified] }}</template></span>
        <span v-if="s.reason" class="step-reason">{{ s.reason }}</span>
        <details class="step-details">
          <summary>Details<span class="sr-only"> for {{ s.name }}</span></summary>
          <dl>
            <dt>Action</dt>
            <dd>{{ s.actionId }}</dd>
            <template v-if="s.outcome">
              <dt>Outcome</dt>
              <dd>{{ s.outcome }}</dd>
            </template>
            <template v-for="(v, k) in s.summary ?? {}" :key="k">
              <dt>{{ k }}</dt>
              <dd>{{ v }}</dd>
            </template>
            <template v-if="s.targets?.length">
              <dt>Records</dt>
              <dd>{{ s.targets.map((t) => t.slice(t.indexOf(':') + 1)).join(', ') }}</dd>
            </template>
          </dl>
        </details>
      </li>
    </ol>
    <button v-if="foldable" type="button" class="secondary steps-toggle" :aria-expanded="showAllSteps" :aria-controls="stepsId" @click="showAllSteps = !showAllSteps">
      {{ showAllSteps ? 'Show fewer steps' : `Show all ${run.steps.length} steps` }}
    </button>
    <ResultTable v-if="showTable" :steps="run.steps" :labels="LABEL" />
    <div v-if="run.clarification?.options?.length" class="options" role="group" :aria-label="run.clarification.question || 'Choose one'">
      <button v-for="o in run.clarification.options" :key="o.id" type="button" class="secondary" :disabled="disabled" @click="$emit('choose', o.label)">{{ o.label }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RunStep, StepStatus } from '../api/client'

const props = defineProps<{ steps: RunStep[]; labels: Record<StepStatus, string> }>()
const COLLAPSED = 10
const all = ref(false)
const rows = computed(() =>
  props.steps.flatMap((s) =>
    (s.targets ?? []).map((t) => ({ key: `${s.id}:${t}`, record: t.slice(t.indexOf(':') + 1), name: s.name, status: props.labels[s.status], reason: s.reason })),
  ),
)
const shown = computed(() => (all.value ? rows.value : rows.value.slice(0, COLLAPSED)))
</script>

<template>
  <div v-if="rows.length" class="table-wrap" tabindex="0" role="region" aria-label="Result table, scrollable">
    <table class="items" data-testid="items">
      <caption>Result for each record</caption>
      <thead>
        <tr><th scope="col">Record</th><th scope="col">Action</th><th scope="col">Result</th></tr>
      </thead>
      <tbody>
        <tr v-for="r in shown" :key="r.key">
          <th scope="row">{{ r.record }}</th>
          <td>{{ r.name }}</td>
          <td>{{ r.status }}<template v-if="r.reason"> · {{ r.reason }}</template></td>
        </tr>
      </tbody>
    </table>
    <button v-if="rows.length > COLLAPSED" type="button" class="secondary" :aria-expanded="all" @click="all = !all">
      {{ all ? 'Show fewer' : `Show all ${rows.length} rows` }}
    </button>
  </div>
</template>

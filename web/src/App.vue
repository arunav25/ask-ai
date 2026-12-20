<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import BenchmarksPage from './components/BenchmarksPage.vue'
import ChatView from './components/ChatView.vue'

/** A hash route keeps the static server unchanged: /#/benchmarks. */
const onBench = () => location.hash === '#/benchmarks'
const bench = ref(onBench())
const sync = () => (bench.value = onBench())
onMounted(() => window.addEventListener('hashchange', sync))
onBeforeUnmount(() => window.removeEventListener('hashchange', sync))
</script>

<template>
  <BenchmarksPage v-if="bench" />
  <ChatView v-else />
</template>

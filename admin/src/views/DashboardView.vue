<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from '../api'
import { busy, run } from '../session'
const stats = ref<Record<string, number>>({})
const counters = { pending: '待审核司机', online: '在线司机', calls: '今日叫车', completed: '今日完成', expired: '今日过期' }
const load = () =>
  run(async () => {
    stats.value = await api('dashboard')
  })
onMounted(load)
</script>
<template>
  <header>
    <h1>运营概况</h1>
    <t-button variant="outline" :loading="busy" @click="load">刷新</t-button>
  </header>
  <section class="stats">
    <article v-for="(text, key) in counters" :key="key" class="card">
      <p>{{ text }}</p>
      <strong>{{ stats[key] ?? '—' }}</strong>
    </article>
  </section>
</template>

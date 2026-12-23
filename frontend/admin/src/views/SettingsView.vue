<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api } from '../lib/api'
import { busy, run } from '../lib/session'
import { useRead } from '../lib/read'
import ReadState from '../components/ReadState.vue'
type Settings = {
  serviceCity: string
  radiusMeters: number
  orderTimeoutSeconds: number
  announcement: string
}
const settings = ref<Settings>()
const saved = ref<Settings>()
const { state, load } = useRead(async () => {
  const current = await api<Settings>('settings')
  saved.value = current
  settings.value = { ...current }
})
function retry() {
  void run(load)
}
onMounted(retry)
function save() {
  if (!settings.value || state.value !== 'ready' || busy.value) return
  const submitted = { ...settings.value }
  void run(async () => {
    await api('saveSettings', { data: submitted })
    saved.value = submitted
    void MessagePlugin.success('平台设置已保存')
  })
}
</script>
<template>
  <header><h1>平台设置</h1></header>
  <ReadState :state="state" label="平台设置" @retry="retry" />
  <form v-if="state === 'ready' && settings" class="card settings" @submit.prevent="save">
    <fieldset class="edit-fields" :disabled="busy">
      <label>运营城市<input v-model.trim="settings.serviceCity" required maxlength="40" /></label>
      <label
        >接单半径（最多 2500 米）<input
          v-model.number="settings.radiusMeters"
          type="number"
          required
          min="1"
          max="2500"
      /></label>
      <label
        >等待时限（秒）<input v-model.number="settings.orderTimeoutSeconds" type="number" required min="1"
      /></label>
      <label>首页公告<textarea v-model="settings.announcement" maxlength="200" /></label>
    </fieldset>
    <t-button type="submit" :disabled="busy || JSON.stringify(settings) === JSON.stringify(saved)"
      >保存设置</t-button
    >
  </form>
</template>

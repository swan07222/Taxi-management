<script setup lang="ts">
import { onMounted, reactive } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api } from '../api'
import { busy, run } from '../session'
const settings = reactive({ serviceCity: '', radiusMeters: 2500, orderTimeoutSeconds: 300, announcement: '' })
onMounted(() =>
  run(async () => {
    Object.assign(settings, await api('settings'))
  }),
)
function save() {
  void run(async () => {
    await api('saveSettings', { data: settings })
    void MessagePlugin.success('平台设置已保存')
  })
}
</script>
<template>
  <header><h1>平台设置</h1></header>
  <form class="card settings" @submit.prevent="save">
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
    <t-button type="submit" :disabled="busy">保存设置</t-button>
  </form>
</template>

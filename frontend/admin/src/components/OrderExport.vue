<script setup lang="ts">
import { ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { exportColumns } from '../lib/columns'
import { busy, exportsMade, run } from '../lib/session'

const props = defineProps<{ query?: Record<string, string>; scope: string; exportable: boolean }>()
const picker = ref<HTMLDialogElement>()
const picked = ref(Object.keys(exportColumns))
const progress = ref('')
function show() {
  // The last result may belong to another filter. Keep it only while that export still runs.
  if (!busy.value) progress.value = ''
  picker.value?.showModal()
}
defineExpose({ show })
function download() {
  const query = props.query
  if (!props.exportable || !query) return
  if (!picked.value.length) return void MessagePlugin.warning('请至少选择一列')
  void run(async () => {
    const { exportOrders } = await import('../lib/export')
    progress.value = '正在准备导出…'
    try {
      const n = await exportOrders(
        query,
        picked.value,
        (count) => (progress.value = '已读取 ' + count + ' 条，正在生成文件…'),
      )
      progress.value = '已生成 ' + n + ' 条订单'
      exportsMade.value = [
        new Date().toLocaleTimeString() + ' · ' + progress.value,
        ...exportsMade.value,
      ].slice(0, 5)
      picker.value?.close()
    } catch (e) {
      progress.value = '导出失败，请重试'
      throw e
    }
  })
}
</script>
<template>
  <dialog ref="picker">
    <header>
      <h2>选择导出列</h2>
      <button @click="picker?.close()">关闭</button>
    </header>
    <form @submit.prevent="download">
      <div class="checks">
        <label v-for="(text, key) in exportColumns" :key="key"
          ><input v-model="picked" type="checkbox" :value="key" />{{ text }}</label
        >
      </div>
      <p>导出范围：{{ scope }}。单次最多 10000 条。导出操作会记入操作日志。</p>
      <t-button type="submit" :loading="busy" block>导出 Excel</t-button>
      <p role="status">{{ progress }}</p>
    </form>
  </dialog>
</template>
<style scoped>
dialog p {
  overflow-wrap: anywhere;
}
</style>

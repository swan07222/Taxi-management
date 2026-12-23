<script setup lang="ts">
// Add or edit a recommended pickup point, or save a busy pickup spot as one.
import { reactive, ref } from 'vue'
import { api } from '../lib/api'
import type { Hot, Spot } from '../lib/areas'
import { busy, run } from '../lib/session'

// Reloads the lists behind the dialog after a save.
const props = defineProps<{ reload: () => Promise<unknown> }>()
const spotEditor = ref<HTMLDialogElement>()
const spot = reactive({ id: '', name: '', kind: 'pickup', longitude: '', latitude: '', enabled: true })
// Busy spots are averages with long decimals and full addresses; fit them to what the form accepts.
const degrees = (n: number | undefined) => (n == null ? '' : String(Number(n.toFixed(6))))
function editSpot(s?: Spot | Hot) {
  const saved = s && '_id' in s ? s : undefined
  Object.assign(spot, {
    id: saved?._id || '',
    name: saved?.name || (s && 'address' in s ? s.address.trim().slice(0, 30) : ''),
    kind: saved?.kind || 'pickup',
    longitude: degrees(saved ? saved.location.longitude : (s as Hot | undefined)?.longitude),
    latitude: degrees(saved ? saved.location.latitude : (s as Hot | undefined)?.latitude),
    enabled: saved?.enabled ?? true,
  })
  spotEditor.value?.showModal()
}
function saveSpot() {
  void run(async () => {
    await api('saveSpot', {
      id: spot.id || undefined,
      name: spot.name,
      kind: spot.kind,
      enabled: spot.enabled,
      location: { longitude: Number(spot.longitude), latitude: Number(spot.latitude) },
    })
    spotEditor.value?.close()
    await props.reload()
  })
}
defineExpose({ editSpot })
</script>
<template>
  <dialog ref="spotEditor">
    <header>
      <h2>{{ spot.id ? '编辑地点' : '新增地点' }}</h2>
      <button @click="spotEditor?.close()">关闭</button>
    </header>
    <form @submit.prevent="saveSpot">
      <label>名称<input v-model.trim="spot.name" required maxlength="30" /></label>
      <label
        >类型<select v-model="spot.kind">
          <option value="pickup">推荐上车点</option>
          <option value="hot">热点（仅后台参考）</option>
        </select></label
      >
      <label>经度<input v-model="spot.longitude" type="number" step="0.000001" required /></label>
      <label>纬度<input v-model="spot.latitude" type="number" step="0.000001" required /></label>
      <label class="checks"><input v-model="spot.enabled" type="checkbox" />启用</label>
      <t-button type="submit" :loading="busy" block>保存地点</t-button>
    </form>
  </dialog>
</template>

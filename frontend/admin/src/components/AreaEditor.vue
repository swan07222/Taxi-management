<script setup lang="ts">
// Add or edit a service area: its boundary and, for cities and key areas, its own rules.
import { computed, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api } from '../lib/api'
import { kinds, type Area } from '../lib/areas'
import { toFen } from '../lib/confirm'
import { boundary } from '../lib/polygon'
import { busy, run } from '../lib/session'

// Reloads the lists behind the dialog after a save.
const props = defineProps<{ reload: () => Promise<unknown> }>()
// The boundary is entered as one "经度,纬度" pair per line, copied from a map picker.
const editor = ref<HTMLDialogElement>()
const area = reactive({
  id: '',
  name: '',
  kind: 'key',
  ring: '',
  enabled: true,
  mode: '',
  assignSeconds: '',
  base: '',
  perKm: '',
})
function edit(a?: Area) {
  Object.assign(area, {
    id: a?._id || '',
    name: a?.name || '',
    kind: a?.kind || 'key',
    ring: (a?.polygon || []).map((p) => p.join(',')).join('\n'),
    enabled: a?.enabled ?? true,
    mode: a?.dispatch?.mode || '',
    assignSeconds: a?.dispatch?.assignSeconds ? String(a.dispatch.assignSeconds) : '',
    base: a?.fare?.base != null ? (a.fare.base / 100).toFixed(2) : '',
    perKm: a?.fare?.perKm != null ? (a.fare.perKm / 100).toFixed(2) : '',
  })
  editor.value?.showModal()
}
const lines = computed(() => boundary(area.ring))
const ring = computed(() => lines.value.points)
// A small outline so staff can see the shape before saving.
const preview = computed(() => {
  const r = ring.value
  if (r.length < 3) return ''
  const xs = r.map((p) => p[0])
  const ys = r.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const scale = 180 / Math.max(x1 - x0, y1 - y0, 1e-6)
  return r.map(([x, y]) => `${10 + (x - x0) * scale},${190 - (y - y0) * scale}`).join(' ')
})
// Number inputs give 0 for a typed zero, which is a real override (a free start, say); only an
// empty field means "use the city rule".
const given = (v: unknown) => v !== '' && v != null
function saveArea() {
  const { points, invalid } = lines.value
  if (invalid.length)
    return void MessagePlugin.error('边界第 ' + invalid.join('、') + ' 行不是有效的「经度,纬度」，请修改')
  if (points.length < 3) return void MessagePlugin.error('边界至少需要 3 个顶点')
  const dispatch =
    area.mode || given(area.assignSeconds)
      ? {
          ...(area.mode ? { mode: area.mode } : {}),
          ...(given(area.assignSeconds) ? { assignSeconds: Number(area.assignSeconds) } : {}),
        }
      : null
  const fare =
    given(area.base) || given(area.perKm)
      ? {
          ...(given(area.base) ? { base: toFen(area.base) } : {}),
          ...(given(area.perKm) ? { perKm: toFen(area.perKm) } : {}),
        }
      : null
  void run(async () => {
    await api('saveArea', {
      id: area.id || undefined,
      name: area.name,
      kind: area.kind,
      polygon: ring.value,
      enabled: area.enabled,
      dispatch,
      fare,
    })
    editor.value?.close()
    void MessagePlugin.success('区域已保存')
    await props.reload()
  })
}
defineExpose({ edit })
</script>
<template>
  <dialog ref="editor">
    <header>
      <h2>{{ area.id ? '编辑区域' : '新增区域' }}</h2>
      <button @click="editor?.close()">关闭</button>
    </header>
    <form @submit.prevent="saveArea">
      <label>名称<input v-model.trim="area.name" required maxlength="30" /></label>
      <label
        >类型<select v-model="area.kind">
          <option v-for="(text, key) in kinds" :key="key" :value="key">{{ text }}</option>
        </select></label
      >
      <label
        >边界顶点（每行一个「经度,纬度」，至少 3 个）<textarea
          v-model="area.ring"
          rows="6"
          required
          placeholder="129.50,42.90&#10;129.55,42.90&#10;129.55,42.85"
        />
      </label>
      <p v-if="lines.invalid.length" class="flag" role="alert">
        第 {{ lines.invalid.join('、') }} 行不是有效的「经度,纬度」
      </p>
      <svg v-if="preview" viewBox="0 0 200 200" width="160" height="160" aria-label="边界预览">
        <polygon :points="preview" class="preview" />
      </svg>
      <label class="checks"><input v-model="area.enabled" type="checkbox" />启用</label>
      <template v-if="area.kind !== 'blocked'">
        <h3>区域单独规则（留空则使用全局规则）</h3>
        <div class="grid-form">
          <label
            >派单方式<select v-model="area.mode">
              <option value="">沿用全局</option>
              <option value="grab">抢单</option>
              <option value="assign">指派</option>
            </select></label
          >
          <label>指派等待（秒）<input v-model="area.assignSeconds" type="number" min="5" max="300" /></label>
          <label>起步价（元）<input v-model="area.base" type="number" min="0" step="0.01" /></label>
          <label>里程费（元/公里）<input v-model="area.perKm" type="number" min="0" step="0.01" /></label>
        </div>
      </template>
      <t-button type="submit" :loading="busy" block>保存区域</t-button>
    </form>
  </dialog>
</template>
<style scoped>
.preview {
  fill: var(--accent);
  fill-opacity: 0.2;
  stroke: var(--ink);
  stroke-width: 2;
}
</style>

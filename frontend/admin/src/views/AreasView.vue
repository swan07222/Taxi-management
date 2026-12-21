<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api } from '../api'
import { confirmTwice, toFen } from '../confirm'
import { busy, run } from '../session'

// 区域与地图: service cities, key areas with their own rules, no-service zones, recommended
// pickup points and the busiest pickup spots of the last week.
type Area = {
  _id: string
  name: string
  kind: 'city' | 'key' | 'blocked'
  polygon: [number, number][]
  enabled: boolean
  fare: Record<string, number> | null
  dispatch: { mode?: string; assignSeconds?: number } | null
}
type Spot = {
  _id: string
  name: string
  kind: 'pickup' | 'hot'
  location: { longitude: number; latitude: number }
  enabled: boolean
}
type Hot = { count: number; address: string; longitude: number; latitude: number }
const kinds = { city: '服务城市', key: '重点区域', blocked: '禁止服务区' }
const tab = ref<'areas' | 'spots' | 'hot'>('areas')
const areas = ref<Area[]>([])
const spots = ref<Spot[]>([])
const hot = ref<Hot[]>([])
const load = () =>
  run(async () => {
    areas.value = (await api<{ items: Area[] }>('areas')).items
    spots.value = (await api<{ items: Spot[] }>('spots')).items
  })
onMounted(load)
function loadHot() {
  tab.value = 'hot'
  void run(async () => {
    hot.value = (await api<{ items: Hot[] }>('hotSpots')).items
  })
}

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
const ring = computed(
  () =>
    area.ring
      .split('\n')
      .map((line) =>
        line
          .split(/[,，\s]+/)
          .filter(Boolean)
          .map(Number),
      )
      .filter((p) => p.length === 2 && p.every(Number.isFinite)) as [number, number][],
)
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
function saveArea() {
  const dispatch =
    area.mode || area.assignSeconds
      ? {
          ...(area.mode ? { mode: area.mode } : {}),
          ...(area.assignSeconds ? { assignSeconds: Number(area.assignSeconds) } : {}),
        }
      : null
  const fare =
    area.base || area.perKm
      ? {
          ...(area.base ? { base: toFen(area.base) } : {}),
          ...(area.perKm ? { perKm: toFen(area.perKm) } : {}),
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
    await load()
  })
}
function removeArea(a: Area) {
  if (!confirmTwice(`删除区域「${a.name}」？使用该区域的账号数据范围、司机区域和公告会失去关联。`)) return
  void run(async () => {
    await api('removeArea', { id: a._id, confirmed: true })
    await load()
  })
}

const spotEditor = ref<HTMLDialogElement>()
const spot = reactive({ id: '', name: '', kind: 'pickup', longitude: '', latitude: '', enabled: true })
function editSpot(s?: Spot | Hot) {
  const saved = s && '_id' in s ? s : undefined
  Object.assign(spot, {
    id: saved?._id || '',
    name: saved?.name || (s && 'address' in s ? s.address : ''),
    kind: saved?.kind || 'pickup',
    longitude: String((saved ? saved.location.longitude : (s as Hot | undefined)?.longitude) ?? ''),
    latitude: String((saved ? saved.location.latitude : (s as Hot | undefined)?.latitude) ?? ''),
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
    await load()
  })
}
function removeSpot(s: Spot) {
  if (!confirmTwice(`删除地点「${s.name}」？`)) return
  void run(async () => {
    await api('removeSpot', { id: s._id, confirmed: true })
    await load()
  })
}
</script>
<template>
  <header>
    <h1>区域与地图</h1>
    <div class="tools">
      <t-button v-if="tab === 'areas'" :disabled="busy" @click="edit()">新增区域</t-button>
      <t-button v-if="tab === 'spots'" :disabled="busy" @click="editSpot()">新增地点</t-button>
    </div>
  </header>
  <div class="tabs">
    <button :class="{ selected: tab === 'areas' }" @click="tab = 'areas'">服务区域</button>
    <button :class="{ selected: tab === 'spots' }" @click="tab = 'spots'">推荐上车点</button>
    <button :class="{ selected: tab === 'hot' }" @click="loadHot">热门上车地点</button>
  </div>
  <section v-if="tab === 'areas'" class="card records">
    <p>
      设置了服务城市边界后，边界外不能叫车；禁止服务区内任何时候都不能叫车；重点区域可单独设置派单方式和价格。接单半径和等待时限在「平台设置」中修改。
    </p>
    <table>
      <thead>
        <tr>
          <th>名称</th>
          <th>类型</th>
          <th>顶点</th>
          <th>单独规则</th>
          <th>状态</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="a in areas" :key="a._id">
          <td data-label="名称">
            {{ a.name }}<small>{{ a._id }}</small>
          </td>
          <td data-label="类型">{{ kinds[a.kind] }}</td>
          <td data-label="顶点">{{ a.polygon.length }}</td>
          <td data-label="单独规则">{{ a.dispatch || a.fare ? '有' : '—' }}</td>
          <td data-label="状态">{{ a.enabled ? '启用' : '停用' }}</td>
          <td class="actions">
            <button :disabled="busy" @click="edit(a)">编辑</button>
            <button class="danger" :disabled="busy" @click="removeArea(a)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="!areas.length" class="empty">未设置区域，所有地点都可叫车</p>
  </section>
  <section v-if="tab === 'spots'" class="card records">
    <p>推荐上车点会在乘客附近 1.5 公里内显示，方便乘客选择好停车的位置。</p>
    <table>
      <thead>
        <tr>
          <th>名称</th>
          <th>类型</th>
          <th>经纬度</th>
          <th>状态</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="s in spots" :key="s._id">
          <td data-label="名称">{{ s.name }}</td>
          <td data-label="类型">{{ s.kind === 'pickup' ? '推荐上车点' : '热点' }}</td>
          <td data-label="经纬度">{{ s.location.longitude }}, {{ s.location.latitude }}</td>
          <td data-label="状态">{{ s.enabled ? '启用' : '停用' }}</td>
          <td class="actions">
            <button :disabled="busy" @click="editSpot(s)">编辑</button>
            <button class="danger" :disabled="busy" @click="removeSpot(s)">删除</button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="!spots.length" class="empty">暂无地点</p>
  </section>
  <section v-if="tab === 'hot'" class="card records">
    <p>最近 7 天上车最多的位置（约 500 米范围合并）。可一键设为推荐上车点。</p>
    <table>
      <thead>
        <tr>
          <th>上车次数</th>
          <th>地址</th>
          <th>经纬度</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(h, i) in hot" :key="i">
          <td data-label="上车次数">{{ h.count }}</td>
          <td data-label="地址">{{ h.address || '—' }}</td>
          <td data-label="经纬度">{{ h.longitude }}, {{ h.latitude }}</td>
          <td class="actions"><button :disabled="busy" @click="editSpot(h)">设为上车点</button></td>
        </tr>
      </tbody>
    </table>
    <p v-if="!hot.length" class="empty">{{ busy ? '正在统计…' : '暂无数据' }}</p>
  </section>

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
      <svg v-if="preview" viewBox="0 0 200 200" width="160" height="160" aria-label="边界预览">
        <polygon :points="preview" fill="#ffd10033" stroke="#16160f" stroke-width="2" />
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

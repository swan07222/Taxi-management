<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from '../lib/api'
import { kinds, type Area, type Hot, type Spot } from '../lib/areas'
import { confirmTwice } from '../lib/confirm'
import { busy, commit, run } from '../lib/session'
import { useRead } from '../lib/read'
import ReadState from '../components/ReadState.vue'
import AreaEditor from '../components/AreaEditor.vue'
import SpotEditor from '../components/SpotEditor.vue'
import AreaOverview from '../components/AreaOverview.vue'

// 区域与地图: service cities, key areas with their own rules, no-service zones, recommended
// pickup points and the busiest pickup spots of the last week.
const tab = ref<'areas' | 'spots' | 'hot'>('areas')
const areas = ref<Area[]>([])
const spots = ref<Spot[]>([])
const hot = ref<Hot[]>([])
const areaList = useRead(async () => {
  areas.value = (await api<{ items: Area[] }>('areas')).items
})
const spotList = useRead(async () => {
  spots.value = (await api<{ items: Spot[] }>('spots')).items
})
const hotList = useRead(async () => {
  hot.value = (await api<{ items: Hot[] }>('hotSpots')).items
})
const reads = { areas: areaList, spots: spotList, hot: hotList }
const labels = { areas: '服务区域', spots: '推荐上车点', hot: '热门上车地点' }
async function fetchLists() {
  await Promise.all([areaList.load(), spotList.load()])
}
onMounted(() => run(fetchLists))
function retry() {
  void run(reads[tab.value].load, { queue: true })
}
function loadHot() {
  tab.value = 'hot'
  retry()
}

// The editors reload both lists after a save.
const areaEditor = ref<InstanceType<typeof AreaEditor>>()
const spotEditor = ref<InstanceType<typeof SpotEditor>>()
const edit = (a?: Area) => areaEditor.value?.edit(a)
const editSpot = (s?: Spot | Hot) => spotEditor.value?.editSpot(s)
async function removeArea(a: Area) {
  if (
    !(await confirmTwice(`删除区域「${a.name}」？使用该区域的账号数据范围、司机区域和公告会失去关联。`, {
      confirmText: '删除',
    }))
  )
    return
  void commit(async () => {
    await api('removeArea', { id: a._id, confirmed: true })
    await fetchLists()
  })
}

async function removeSpot(s: Spot) {
  if (!(await confirmTwice(`删除地点「${s.name}」？`, { confirmText: '删除' }))) return
  void commit(async () => {
    await api('removeSpot', { id: s._id, confirmed: true })
    await fetchLists()
  })
}
</script>
<template>
  <header>
    <h1>区域与地图</h1>
    <div class="tools">
      <t-button v-if="tab === 'areas'" :disabled="busy || areaList.state.value !== 'ready'" @click="edit()"
        >新增区域</t-button
      >
      <t-button
        v-if="tab === 'spots'"
        :disabled="busy || spotList.state.value !== 'ready'"
        @click="editSpot()"
        >新增地点</t-button
      >
    </div>
  </header>
  <div class="tabs">
    <button :class="{ selected: tab === 'areas' }" @click="tab = 'areas'">服务区域</button>
    <button :class="{ selected: tab === 'spots' }" @click="tab = 'spots'">推荐上车点</button>
    <button :class="{ selected: tab === 'hot' }" @click="loadHot">热门上车地点</button>
  </div>
  <ReadState :state="reads[tab].state.value" :label="labels[tab]" @retry="retry" />
  <template v-if="reads[tab].state.value === 'ready'">
    <AreaOverview
      :areas="tab === 'areas' ? areas : []"
      :spots="tab === 'spots' ? spots : []"
      :hot="tab === 'hot' ? hot : []"
    />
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
      <p v-if="!areas.length" class="empty">未设置服务区域</p>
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
      <p v-if="!hot.length" class="empty">暂无数据</p>
    </section>
  </template>
  <AreaEditor ref="areaEditor" :reload="fetchLists" />
  <SpotEditor ref="spotEditor" :reload="fetchLists" />
</template>

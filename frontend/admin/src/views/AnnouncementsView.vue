<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../lib/api'
import { display } from '../lib/columns'
import { confirmOnce } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { busy, commit, run } from '../lib/session'
import ReadState from '../components/ReadState.vue'
import { useRead } from '../lib/read'
import Pager from '../components/Pager.vue'
import FeedPanel from '../components/FeedPanel.vue'

// Announcements for passengers, drivers or both, optionally limited to one area. The newest
// active one that applies is shown in the Mini Program; the list keeps the history.
const { items, more, page, failed, total, reload, load } = usePagedList('announcements')
const areas = ref<{ _id: string; name: string }[]>([])
const globalAllowed = ref(false)
const { state, load: readAreas } = useRead(async () => {
  const response = await api<{ items: { _id: string; name: string }[]; global: boolean }>('announcementAreas')
  areas.value = response.items
  globalAllowed.value = response.global
})
function retry() {
  void run(readAreas, { queue: true })
}
onMounted(() => {
  void reload(0)
  retry()
})
const audiences = { all: '全部用户', passenger: '乘客', driver: '司机' }
const draft = reactive({
  title: '',
  content: '',
  audience: 'all',
  areaId: undefined as string | undefined,
  until: '',
})
const selection = computed(
  () =>
    state.value === 'ready' &&
    (draft.areaId === '' ? globalAllowed.value : areas.value.some((a) => a._id === draft.areaId)),
)
async function publish() {
  if (!selection.value || busy.value) return
  const expiresAt = draft.until ? Date.parse(draft.until + 'T23:59:59+08:00') : null
  const audience = audiences[draft.audience as keyof typeof audiences]
  if (
    !(await confirmOnce(
      `向${audience}发布「${draft.title}」？\n区域：${areaName(draft.areaId)}\n截止：${draft.until ? draft.until + ' 23:59:59（北京时间）' : '长期有效'}`,
      { confirmText: '发布' },
    ))
  )
    return
  void commit(async () => {
    await api('saveAnnouncement', { ...draft, expiresAt })
    Object.assign(draft, { title: '', content: '', audience: 'all', areaId: undefined, until: '' })
    void MessagePlugin.success('公告已发布')
    await load(0)
  })
}
async function toggle(row: Row) {
  const audience = audiences[row.audience as keyof typeof audiences]
  const expiry = row.expiresAt ? display(row, 'expiresAt') + '（北京时间）' : '长期有效'
  if (row.retired) return
  const question = row.active
    ? '撤下这条公告？'
    : `向${audience}重新发布「${row.title}」？\n区域：${areaName(row.areaId)}\n截止：${expiry}`
  if (!(await confirmOnce(question, { danger: !!row.active, confirmText: row.active ? '撤下' : '发布' })))
    return
  void commit(async () => {
    await api('saveAnnouncement', { id: row._id, active: !row.active })
    await load(page.value)
  })
}
const ended = (row: Row) => !!row.expiresAt && Number(row.expiresAt) <= Date.now()
const areaName = (id: unknown) =>
  areas.value.find((a) => a._id === id)?.name || (id ? String(id) : '全部区域')
</script>
<template>
  <header><h1>公告与动态</h1></header>
  <FeedPanel :limited="state === 'ready' && !globalAllowed" />
  <form class="card settings" @submit.prevent="publish">
    <h2>发布新公告</h2>
    <fieldset class="edit-fields" :disabled="busy">
      <label>标题<input v-model.trim="draft.title" required maxlength="30" /></label>
      <label>内容<textarea v-model.trim="draft.content" required maxlength="500" /></label>
      <ReadState :state="state" label="公告区域" @retry="retry" />
      <p v-if="state === 'ready' && !globalAllowed && !areas.length" role="alert">当前账号没有可发布的区域</p>
      <div class="grid-form">
        <label
          >对象<select v-model="draft.audience">
            <option v-for="(text, key) in audiences" :key="key" :value="key">{{ text }}</option>
          </select></label
        >
        <label
          >区域<select v-model="draft.areaId" :disabled="state !== 'ready'">
            <option :value="undefined" disabled>请选择发布区域</option>
            <option v-if="globalAllowed" value="">全部区域</option>
            <option v-for="a in areas" :key="a._id" :value="a._id">{{ a.name }}</option>
          </select></label
        >
        <label>截止日期（可选）<input v-model="draft.until" type="date" /></label>
      </div>
    </fieldset>
    <t-button type="submit" :disabled="busy || !selection">发布</t-button>
  </form>
  <section class="card records">
    <h2>历史公告</h2>
    <table>
      <thead>
        <tr>
          <th>发布时间</th>
          <th>标题</th>
          <th>对象</th>
          <th>区域</th>
          <th>截止</th>
          <th>状态</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in items" :key="row._id">
          <td data-label="发布时间">{{ display(row, 'createdAt') }}</td>
          <td data-label="标题">
            {{ row.title }}<small>{{ row.content }}</small>
          </td>
          <td data-label="对象">{{ audiences[row.audience as keyof typeof audiences] }}</td>
          <td data-label="区域">{{ areaName(row.areaId) }}</td>
          <td data-label="截止">{{ display(row, 'expiresAt') }}</td>
          <td data-label="状态">{{ !row.active ? '已撤下' : ended(row) ? '已过期' : '展示中' }}</td>
          <td class="actions">
            <span v-if="row.retired">已归档</span
            ><button
              v-else
              :class="{ danger: row.active }"
              :disabled="busy || (!row.active && ended(row))"
              @click="toggle(row)"
            >
              {{ row.active ? '撤下' : '重新发布' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" :failed="failed" :total="total" @go="reload" />
  </section>
</template>

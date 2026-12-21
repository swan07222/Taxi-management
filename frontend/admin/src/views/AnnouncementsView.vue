<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../api'
import { display } from '../columns'
import { confirmOnce } from '../confirm'
import { usePagedList } from '../list'
import { busy, run } from '../session'
import Pager from './Pager.vue'

// Announcements for passengers, drivers or both, optionally limited to one area. The newest
// active one that applies is shown in the Mini Program; the list keeps the history.
const { items, more, page, failed, total, reload, load } = usePagedList('announcements')
const areas = ref<{ _id: string; name: string }[]>([])
onMounted(() => {
  void reload(0)
  void api<{ items: { _id: string; name: string }[] }>('areas').then(
    (r) => (areas.value = r.items),
    () => undefined,
  )
})
const audiences = { all: '全部用户', passenger: '乘客', driver: '司机' }
const draft = reactive({ title: '', content: '', audience: 'all', areaId: '', until: '' })
async function publish() {
  const expiresAt = draft.until ? Date.parse(draft.until + 'T23:59:59+08:00') : null
  const audience = audiences[draft.audience as keyof typeof audiences]
  if (!(await confirmOnce(`向${audience}发布「${draft.title}」？`, { confirmText: '发布' }))) return
  void run(async () => {
    await api('saveAnnouncement', { ...draft, expiresAt })
    Object.assign(draft, { title: '', content: '', audience: 'all', areaId: '', until: '' })
    void MessagePlugin.success('公告已发布')
    await load(0)
  })
}
async function toggle(row: Row) {
  const question = row.active ? '撤下这条公告？' : '重新发布这条公告？'
  if (!(await confirmOnce(question, { danger: !!row.active, confirmText: row.active ? '撤下' : '发布' })))
    return
  void run(async () => {
    await api('saveAnnouncement', { id: row._id, active: !row.active })
    await load(page.value)
  })
}
const areaName = (id: unknown) =>
  areas.value.find((a) => a._id === id)?.name || (id ? String(id) : '全部区域')
</script>
<template>
  <header><h1>公告通知</h1></header>
  <form class="card settings" @submit.prevent="publish">
    <h2>发布新公告</h2>
    <label>标题<input v-model.trim="draft.title" required maxlength="30" /></label>
    <label>内容<textarea v-model.trim="draft.content" required maxlength="500" /></label>
    <div class="grid-form">
      <label
        >对象<select v-model="draft.audience">
          <option v-for="(text, key) in audiences" :key="key" :value="key">{{ text }}</option>
        </select></label
      >
      <label
        >区域<select v-model="draft.areaId">
          <option value="">全部区域</option>
          <option v-for="a in areas" :key="a._id" :value="a._id">{{ a.name }}</option>
        </select></label
      >
      <label>截止日期（可选）<input v-model="draft.until" type="date" /></label>
    </div>
    <t-button type="submit" :disabled="busy">发布</t-button>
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
          <td data-label="状态">{{ row.active ? '展示中' : '已撤下' }}</td>
          <td class="actions">
            <button :class="{ danger: row.active }" :disabled="busy" @click="toggle(row)">
              {{ row.active ? '撤下' : '重新发布' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" :failed="failed" :total="total" @go="reload" />
  </section>
</template>

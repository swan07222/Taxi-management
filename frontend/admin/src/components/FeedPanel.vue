<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../lib/api'
import { display } from '../lib/columns'
import { askReason, confirmOnce } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { busy, commit, refreshPending } from '../lib/session'
import Pager from './Pager.vue'

// 动态: staff post straight to the feed. A driver's post waits here until it is approved; only
// approved posts are shown to passengers and drivers in the Mini Program.
const status = ref('pending')
const states = { pending: '待审核', published: '展示中', rejected: '已拒绝', withdrawn: '已撤下' }
const { items, more, page, failed, total, reload, load } = usePagedList('feedPosts', () => ({
  status: status.value,
}))
// A role limited to some areas reviews its own drivers' posts but cannot post to everyone.
defineProps<{ limited?: boolean }>()
onMounted(() => void reload(0))
watch(status, () => void reload(0))
const content = ref('')
async function publish() {
  if (busy.value || !content.value) return
  if (!(await confirmOnce('向所有用户发布这条动态？', { confirmText: '发布' }))) return
  void commit(async () => {
    await api('saveFeedPost', { content: content.value })
    content.value = ''
    void MessagePlugin.success('动态已发布')
    await load(0)
  })
}
async function decide(row: Row, decision: 'approve' | 'reject' | 'remove') {
  let reason = ''
  if (decision === 'reject') {
    const text = await askReason('拒绝这条动态', '拒绝原因（司机可见）')
    if (!text) return
    reason = text
  } else if (
    !(await confirmOnce(decision === 'approve' ? '通过并展示这条动态？' : '撤下这条动态？', {
      danger: decision === 'remove',
      confirmText: decision === 'approve' ? '通过' : '撤下',
    }))
  )
    return
  void commit(async () => {
    await api('saveFeedPost', { id: row._id, decision, reason })
    void refreshPending()
    await load(page.value)
  })
}
</script>
<template>
  <section class="card records">
    <div class="tools">
      <h2>动态审核与管理</h2>
      <select v-model="status" aria-label="动态状态">
        <option v-for="(text, key) in states" :key="key" :value="key">{{ text }}</option>
      </select>
    </div>
    <table>
      <thead>
        <tr>
          <th>时间</th>
          <th>发布人</th>
          <th>内容</th>
          <th>状态</th>
          <th class="actions">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in items" :key="row._id">
          <td data-label="时间">{{ display(row, 'createdAt') }}</td>
          <td data-label="发布人">{{ row.author }}</td>
          <td data-label="内容">{{ row.content }}</td>
          <td data-label="状态">
            {{ states[row.status as keyof typeof states] }}<small v-if="row.reason">{{ row.reason }}</small>
          </td>
          <td class="actions">
            <template v-if="row.status === 'pending'">
              <button :disabled="busy" @click="decide(row, 'approve')">通过</button>
              <button class="danger" :disabled="busy" @click="decide(row, 'reject')">拒绝</button>
            </template>
            <button
              v-else-if="row.status === 'published'"
              class="danger"
              :disabled="busy"
              @click="decide(row, 'remove')"
            >
              撤下
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <Pager :page="page" :more="more" :empty="!items.length" :failed="failed" :total="total" @go="reload" />
  </section>
  <form v-if="!limited" class="card settings" @submit.prevent="publish">
    <h2>发布动态</h2>
    <fieldset class="edit-fields" :disabled="busy">
      <label>内容<textarea v-model.trim="content" required maxlength="500" /></label>
    </fieldset>
    <t-button type="submit" :disabled="busy || !content">发布</t-button>
  </form>
</template>

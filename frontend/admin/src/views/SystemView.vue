<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, type Row } from '../lib/api'
import { display } from '../lib/columns'
import { askReason, confirmOnce, confirmTwice } from '../lib/confirm'
import { usePagedList } from '../lib/list'
import { busy, commit, run } from '../lib/session'
import Pager from '../components/Pager.vue'

// 系统设置: data dictionary, Mini Program versions, backups and the registration blacklist.
type Entry = { _id: string; label: string; items: string[] }
const tab = ref<'dictionary' | 'versions' | 'jobs' | 'blacklist'>('dictionary')
const dictionary = ref<(Entry & { text: string })[]>([])
const versions = reactive(usePagedList('versions'))
const jobs = reactive(usePagedList('jobs'))
const blacklist = reactive(usePagedList('blacklist'))
const loaders = {
  dictionary: async () => {
    const r = await api<{ items: Entry[] }>('dictionary')
    dictionary.value = r.items.map((e) => ({ ...e, text: e.items.join('\n') }))
  },
  versions: () => versions.load(0),
  jobs: () => jobs.load(0),
  blacklist: () => blacklist.load(0),
}
function show(next: typeof tab.value) {
  tab.value = next
  // Queued, so a tab chosen while another load runs still loads.
  void run(
    async () => {
      await loaders[next]()
    },
    { queue: true },
  )
}
onMounted(() => show('dictionary'))

function saveEntry(e: Entry & { text: string }) {
  const entered = e.text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const items = [...new Set(entered)]
  void run(async () => {
    await api('saveDictionary', { id: e._id, items })
    void MessagePlugin.success(items.length ? '已保存' : '已恢复默认选项')
    // Only this list: reloading all of them would drop unsaved edits in the others.
    Object.assign(e, { items, text: items.join('\n') })
  })
}

const version = reactive({ version: '', minimum: '', notes: '' })
async function publish() {
  if (
    !(await confirmOnce(`发布版本 ${version.version}？低于 ${version.minimum} 的小程序会提示用户更新。`, {
      confirmText: '发布',
    }))
  )
    return
  void commit(async () => {
    await api('saveVersion', version)
    Object.assign(version, { version: '', minimum: '', notes: '' })
    await loaders.versions()
  })
}

const jobStatus: Record<string, string> = {
  requested: '等待执行',
  running: '执行中',
  done: '完成',
  failed: '失败',
}
async function backup() {
  if (!(await confirmTwice('立即备份数据库？', { danger: false, confirmText: '备份' }))) return
  void commit(async () => {
    await api('requestJob', { kind: 'backup', confirmed: true })
    await loaders.jobs()
  })
}
async function restore(row: Row) {
  const note = await askReason(`从备份 ${row.file} 恢复`, '恢复原因', {
    message: '恢复后，备份之后产生的所有订单、账号和设置变更都会丢失。',
    danger: true,
    typed: true,
    confirmText: '恢复',
  })
  if (!note) return
  void commit(async () => {
    await api('requestJob', { kind: 'restore', file: row.file, note, confirmed: true })
    await loaders.jobs()
  })
}

const entry = reactive({ kind: 'phone', value: '', reason: '' })
function addBlacklist() {
  void run(async () => {
    await api('saveBlacklist', entry)
    Object.assign(entry, { kind: 'phone', value: '', reason: '' })
    await loaders.blacklist()
  })
}
async function removeBlacklist(row: Row) {
  if (
    !(await confirmTwice(`将 ${masked(row._id)} 移出黑名单？对应的手机号或车牌可以重新申请成为司机。`, {
      confirmText: '移出',
    }))
  )
    return
  void commit(async () => {
    await api('removeBlacklist', { id: row._id, confirmed: true })
    await blacklist.load(blacklist.page)
  })
}
const masked = (id: string) => id.replace(/^phone:(\d{3})\d{4}/, '手机 $1****').replace(/^plate:/, '车牌 ')
</script>
<template>
  <header><h1>系统设置</h1></header>
  <div class="tabs">
    <button :class="{ selected: tab === 'dictionary' }" @click="show('dictionary')">数据字典</button>
    <button :class="{ selected: tab === 'versions' }" @click="show('versions')">版本管理</button>
    <button :class="{ selected: tab === 'jobs' }" @click="show('jobs')">备份与恢复</button>
    <button :class="{ selected: tab === 'blacklist' }" @click="show('blacklist')">黑名单</button>
  </div>
  <template v-if="tab === 'dictionary'">
    <p>小程序中的可选项。每行一个，最多 20 个；清空后恢复内置选项。</p>
    <form v-for="e in dictionary" :key="e._id" class="card settings" @submit.prevent="saveEntry(e)">
      <label>{{ e.label }}<textarea v-model="e.text" rows="5" placeholder="使用内置选项" /></label>
      <t-button type="submit" variant="outline" :disabled="busy">保存</t-button>
    </form>
  </template>
  <template v-if="tab === 'versions'">
    <form class="card settings" @submit.prevent="publish">
      <h2>发布新版本</h2>
      <div class="grid-form">
        <label
          >版本号<input
            v-model.trim="version.version"
            required
            pattern="\d{1,3}\.\d{1,3}\.\d{1,3}"
            placeholder="1.4.0"
        /></label>
        <label
          >最低可用版本<input
            v-model.trim="version.minimum"
            required
            pattern="\d{1,3}\.\d{1,3}\.\d{1,3}"
            placeholder="1.2.0"
        /></label>
      </div>
      <label>更新说明<textarea v-model.trim="version.notes" required maxlength="300" /></label>
      <p>先在微信公众平台提交并发布小程序，再在这里登记。低于最低版本的用户会被提示更新。</p>
      <t-button type="submit" :disabled="busy">登记版本</t-button>
    </form>
    <section class="card records">
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>版本</th>
            <th>最低版本</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in versions.items" :key="row._id">
            <td data-label="时间">{{ display(row, 'createdAt') }}</td>
            <td data-label="版本">{{ row.version }}</td>
            <td data-label="最低版本">{{ row.minimum }}</td>
            <td data-label="说明">{{ row.notes }}</td>
          </tr>
        </tbody>
      </table>
      <Pager
        :page="versions.page"
        :more="versions.more"
        :empty="!versions.items.length"
        :failed="versions.failed"
        @go="versions.reload"
      />
    </section>
  </template>
  <template v-if="tab === 'jobs'">
    <section class="card records">
      <div class="tools">
        <t-button :disabled="busy" @click="backup">立即备份</t-button>
        <t-button variant="outline" :disabled="busy" @click="show('jobs')">刷新</t-button>
      </div>
      <p>备份和恢复由数据库服务器上的维护程序执行（scripts/maintenance-worker.cjs），通常几分钟内完成。</p>
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>类型</th>
            <th>文件</th>
            <th>状态</th>
            <th>说明</th>
            <th class="actions">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in jobs.items" :key="row._id">
            <td data-label="时间">{{ display(row, 'createdAt') }}</td>
            <td data-label="类型">{{ row.kind === 'backup' ? '备份' : '恢复' }}</td>
            <td data-label="文件">{{ row.file || '—' }}</td>
            <td data-label="状态" :class="{ flag: row.status === 'failed' }">
              {{ jobStatus[String(row.status)] }}
            </td>
            <td data-label="说明">{{ row.note || '—' }}</td>
            <td class="actions">
              <button
                v-if="row.kind === 'backup' && row.status === 'done'"
                class="danger"
                :disabled="busy"
                @click="restore(row)"
              >
                从此备份恢复
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <Pager
        :page="jobs.page"
        :more="jobs.more"
        :empty="!jobs.items.length"
        :failed="jobs.failed"
        @go="jobs.reload"
      />
    </section>
  </template>
  <template v-if="tab === 'blacklist'">
    <form class="card settings" @submit.prevent="addBlacklist">
      <h2>加入黑名单</h2>
      <div class="grid-form">
        <label
          >类型<select v-model="entry.kind">
            <option value="phone">手机号</option>
            <option value="plate">车牌</option>
          </select></label
        >
        <label
          >{{ entry.kind === 'phone' ? '手机号' : '车牌'
          }}<input v-model.trim="entry.value" required maxlength="12"
        /></label>
        <label>原因<input v-model.trim="entry.reason" required maxlength="60" /></label>
      </div>
      <p>黑名单中的手机号和车牌不能申请成为司机。封禁司机时会自动加入。</p>
      <t-button type="submit" :disabled="busy">加入</t-button>
    </form>
    <section class="card records">
      <table>
        <thead>
          <tr>
            <th>对象</th>
            <th>原因</th>
            <th>时间</th>
            <th class="actions">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in blacklist.items" :key="row._id">
            <td data-label="对象">{{ masked(row._id) }}</td>
            <td data-label="原因">{{ row.reason }}</td>
            <td data-label="时间">{{ display(row, 'createdAt') }}</td>
            <td class="actions"><button :disabled="busy" @click="removeBlacklist(row)">移出</button></td>
          </tr>
        </tbody>
      </table>
      <Pager
        :page="blacklist.page"
        :more="blacklist.more"
        :empty="!blacklist.items.length"
        :failed="blacklist.failed"
        @go="blacklist.reload"
      />
    </section>
  </template>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { api, can } from '../lib/api'
import { askReason } from '../lib/confirm'
import { busy, commit, run } from '../lib/session'

// Paper photos, end dates and pending profile changes for one driver or applicant.
type Papers = Record<string, string>
type Detail = {
  revision: string
  _id: string
  name: string
  phone: string
  plate: string
  vehicleModel: string
  seats: number
  status: string
  expiry: Papers
  papers: { expired: string[]; expiring: string[] }
  photos: Papers
  changes: null | {
    plate?: string
    vehicleModel?: string
    seats?: number
    photos: Papers
    expiry?: Papers
    submittedAt: number
  }
  changeReason: string
  score?: number
  faceCheck: null | { passed: boolean; note: string; at: number; source: string }
  // Applicants only: service areas staff can assign on approval.
  areaId?: string
  areas?: { _id: string; name: string }[]
  global?: boolean
  quality?: {
    accepted: number
    completed: number
    declined: number
    missed: number
    acceptance: number
    completion: number
    rating: number
    ratings: number
    cancels: number
    deductions: number
    complaints: number
  }
}
type Applicant = {
  revision: string
  _id: string
  name: string
  plate: string
  areaId?: string
  areas?: { _id: string; name: string }[]
  global?: boolean
}
const emit = defineEmits<{ changed: []; decide: [applicant: Applicant, approve: boolean] }>()
// 司机审核 opens applicants with its own permission; 司机管理 opens any driver.
const props = withDefaults(defineProps<{ action?: 'driverDetail' | 'applicantDetail' }>(), {
  action: 'driverDetail',
})
const photoLabels: Papers = {
  idCard: '身份证',
  license: '驾驶证',
  vehicleLicense: '行驶证',
  vehiclePhoto: '车辆照片',
  face: '本人正面照',
}
const dateLabels: Papers = {
  license: '驾驶证',
  vehicleLicense: '行驶证',
  permit: '营运证',
  insurance: '车辆保险',
}
const dialog = ref<HTMLDialogElement>()
const detail = ref<Detail>()
const reason = ref('')
function state(kind: string) {
  const p = detail.value?.papers
  return p?.expired.includes(kind) ? '已过期' : p?.expiring.includes(kind) ? '即将到期' : ''
}
async function open(id: string) {
  await run(async () => {
    detail.value = await api<Detail>(props.action, { id })
    reason.value = ''
    dialog.value?.showModal()
  })
}
function review(approve: boolean) {
  const d = detail.value
  if (!d || (!approve && !reason.value)) return void MessagePlugin.warning('请填写驳回原因')
  void commit(async () => {
    await api('reviewChange', { id: d._id, revision: d.revision, approve, reason: reason.value })
    dialog.value?.close()
    void MessagePlugin.success(approve ? '变更已生效' : '已驳回，司机会看到原因')
    emit('changed')
  })
}
// Staff record the outcome of comparing the face photo with the ID card.
async function faceCheck(passed: boolean) {
  const d = detail.value
  if (!d) return
  const note = passed
    ? ''
    : await askReason('人脸核验不通过', '未通过原因', {
        input: { label: '未通过原因', maxlength: 60 },
        danger: true,
        confirmText: '记录',
      })
  if (!passed && !note) return
  void commit(async () => {
    await api('faceCheck', { id: d._id, revision: d.revision, passed, note })
    detail.value = await api<Detail>(props.action, { id: d._id })
    emit('changed')
  })
}
// 司机审核 decides from here after checking the papers; the list view asks for the details.
function decide(approve: boolean) {
  const d = detail.value
  if (!d) return
  dialog.value?.close()
  const { _id, revision, name, plate, areaId, areas, global } = d
  emit('decide', { _id, revision, name, plate, areaId, areas, global }, approve)
}
const checkedAt = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
defineExpose({ open })
</script>
<template>
  <dialog ref="dialog" class="papers-dialog">
    <header>
      <h2>{{ detail?.name }} · {{ detail?.plate }}</h2>
      <button @click="dialog?.close()">关闭</button>
    </header>
    <template v-if="detail">
      <p>
        {{ detail.phone }} · {{ detail.vehicleModel }} · 核载 {{ detail.seats || '未登记' }}
        {{ detail.seats ? '人' : '' }}
      </p>
      <dl v-if="detail.quality" class="quality">
        <dt>服务分</dt>
        <dd>
          {{ detail.score ?? 100 }}（评价 {{ detail.quality.rating || '—' }} 分 /
          {{ detail.quality.ratings }} 条）
        </dd>
        <dt>接单 / 完成</dt>
        <dd>
          {{ detail.quality.accepted }} / {{ detail.quality.completed }}，接单率
          {{ detail.quality.acceptance }}%，完成率 {{ detail.quality.completion }}%
        </dd>
        <dt>拒单 / 未应答</dt>
        <dd>{{ detail.quality.declined }} / {{ detail.quality.missed }}</dd>
        <dt>近 30 天取消</dt>
        <dd>{{ detail.quality.cancels }} 次（本人责任）</dd>
        <dt>投诉</dt>
        <dd>{{ detail.quality.complaints }} 件，累计扣 {{ detail.quality.deductions }} 分</dd>
      </dl>
      <p class="hint">请核对本人正面照与身份证照片是否为同一人，证件是否清晰且在有效期内。</p>
      <p>
        人脸核验：<b v-if="detail.faceCheck" :class="{ danger: !detail.faceCheck.passed }"
          >{{ detail.faceCheck.passed ? '通过' : '未通过'
          }}{{ detail.faceCheck.note ? '（' + detail.faceCheck.note + '）' : '' }} ·
          {{ checkedAt(detail.faceCheck.at) }}</b
        ><span v-else>尚未核验</span>
        <template v-if="can('faceCheck')">
          <button :disabled="busy" @click="faceCheck(true)">核验通过</button>
          <button class="danger" :disabled="busy" @click="faceCheck(false)">核验不通过</button>
        </template>
      </p>
      <div class="photo-grid">
        <figure v-for="(label, kind) in photoLabels" :key="kind">
          <a v-if="detail.photos[kind]" :href="detail.photos[kind]" target="_blank" rel="noopener noreferrer">
            <img :src="detail.photos[kind]" :alt="label" />
          </a>
          <div v-else class="photo-missing">
            {{ kind in detail.photos ? '暂时无法加载，请重新打开' : '未上传' }}
          </div>
          <figcaption>{{ label }}</figcaption>
        </figure>
      </div>
      <table class="dates">
        <tbody>
          <tr v-for="(label, kind) in dateLabels" :key="kind">
            <th>{{ label }}有效期</th>
            <td :class="{ danger: state(kind) === '已过期' }">
              {{ detail.expiry[kind] || '未登记' }} {{ state(kind) }}
            </td>
          </tr>
        </tbody>
      </table>
      <section v-if="detail.changes" class="changes">
        <h3>待审核的资料变更</h3>
        <ul>
          <li v-if="detail.changes.plate">车牌：{{ detail.plate }} → {{ detail.changes.plate }}</li>
          <li v-if="detail.changes.vehicleModel">
            车型：{{ detail.vehicleModel }} → {{ detail.changes.vehicleModel }}
          </li>
          <li v-if="detail.changes.seats">核载：{{ detail.seats || '—' }} → {{ detail.changes.seats }} 人</li>
          <li v-for="(date, kind) in detail.changes.expiry || {}" :key="kind">
            {{ dateLabels[kind] }}有效期：{{ detail.expiry[kind] || '—' }} → {{ date }}
          </li>
        </ul>
        <div class="photo-grid">
          <figure v-for="(url, kind) in detail.changes.photos" :key="kind">
            <a v-if="url" :href="url" target="_blank" rel="noopener noreferrer"
              ><img :src="url" :alt="photoLabels[kind]"
            /></a>
            <div v-else class="photo-missing">暂时无法加载，请重新打开</div>
            <figcaption>新{{ photoLabels[kind] }}</figcaption>
          </figure>
        </div>
        <template v-if="can('reviewChange')">
          <label>驳回原因（司机可见）<textarea v-model.trim="reason" maxlength="60" /></label>
          <div class="row-actions">
            <t-button :loading="busy" @click="review(true)">通过变更</t-button>
            <t-button theme="danger" variant="outline" :loading="busy" @click="review(false)">驳回</t-button>
          </div>
        </template>
      </section>
      <p v-else-if="detail.changeReason" class="hint">上次变更已驳回：{{ detail.changeReason }}</p>
      <div v-if="action === 'applicantDetail' && can('reviewDriver')" class="row-actions decision">
        <t-button :disabled="busy" @click="decide(true)">通过申请</t-button>
        <t-button theme="danger" variant="outline" :disabled="busy" @click="decide(false)">驳回申请</t-button>
      </div>
    </template>
  </dialog>
</template>
<style scoped>
.papers-dialog {
  width: min(760px, 94vw);
}
.photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 12px;
  margin: 12px 0;
}
figure {
  margin: 0;
}
img,
.photo-missing {
  width: 100%;
  height: 110px;
  object-fit: cover;
  border-radius: 6px;
  background: var(--canvas);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-3);
}
figcaption {
  font-size: 14px;
  margin-top: 4px;
}
.quality {
  grid-template-columns: 110px minmax(0, 1fr);
  margin: 8px 0 12px;
}
.dates th {
  text-align: left;
  padding-right: 16px;
  font-weight: 500;
}
.danger {
  color: var(--danger);
}
.hint {
  color: var(--ink-3);
  font-size: 14px;
}
.changes {
  border-top: 1px solid var(--line);
  margin-top: 16px;
  padding-top: 12px;
}
.decision {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.row-actions {
  display: flex;
  gap: 12px;
  margin-top: 12px;
}
</style>

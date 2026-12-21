// Driver identity and vehicle papers. Photos are WeChat cloud storage file IDs, readable only by
// their uploader and by the staff service. Dates are China calendar days, YYYY-MM-DD.
export const photoKinds = ['idCard', 'license', 'vehicleLicense', 'vehiclePhoto', 'face'] as const
export const datedKinds = ['license', 'vehicleLicense', 'permit', 'insurance'] as const
export type PhotoKind = (typeof photoKinds)[number]
export type DatedKind = (typeof datedKinds)[number]
export type Photos = Partial<Record<PhotoKind, string>>
export type Expiry = Partial<Record<DatedKind, string>>
export const photoLabels: Record<PhotoKind, string> = {
  idCard: '身份证',
  license: '驾驶证',
  vehicleLicense: '行驶证',
  vehiclePhoto: '车辆照片',
  face: '本人正面照',
}
export const dateLabels: Record<DatedKind, string> = {
  license: '驾驶证',
  vehicleLicense: '行驶证',
  permit: '营运证',
  insurance: '车辆保险',
}
// Drivers choose up to three; passengers see them on the pickup card.
export const serviceTags = ['熟悉路线', '车内整洁', '不吸烟', '可放行李', '会说朝鲜语', '会说汉语']
// Reminders start this many days before a paper runs out.
export const reminderDays = 30
const dayMs = 86400000
const chinaOffset = 28800000

export function today(now: number) {
  return new Date(now + chinaOffset).toISOString().slice(0, 10)
}
function validDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = Date.parse(s + 'T00:00:00Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}
// Cloud file IDs for the server; local temporary paths are only accepted by the offline demo.
export function validFile(id: unknown, local = false): id is string {
  return (
    typeof id === 'string' &&
    id.length <= 300 &&
    (/^cloud:\/\/[\w.-]+\/[\w./-]+$/.test(id) || (local && /^(wxfile|http|https):\/\/\S+$/.test(id)))
  )
}
export function photosInput(input: unknown, required: readonly PhotoKind[], local = false) {
  const source = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const photos: Photos = {}
  for (const kind of photoKinds) {
    const id = source[kind]
    if (id === undefined || id === '') {
      if (required.includes(kind)) return { error: '请上传' + photoLabels[kind] }
      continue
    }
    if (!validFile(id, local)) return { error: photoLabels[kind] + '上传失败，请重新上传' }
    photos[kind] = id
  }
  return { photos }
}
// Staff may record a date that has already passed; drivers may not submit one.
export function expiryInput(input: unknown, required: readonly DatedKind[], now: number, allowPast = false) {
  const source = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const expiry: Expiry = {}
  for (const kind of datedKinds) {
    const value = source[kind]
    if (value === undefined || value === '') {
      if (required.includes(kind)) return { error: '请填写' + dateLabels[kind] + '有效期' }
      continue
    }
    if (!validDate(value)) return { error: dateLabels[kind] + '有效期格式不正确' }
    if (!allowPast && value < today(now)) return { error: dateLabels[kind] + '已过期，请更新后再提交' }
    expiry[kind] = value
  }
  return { expiry }
}
export function seatsInput(value: unknown) {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 9 ? (value as number) : 0
}
export function tagsInput(value: unknown) {
  if (!Array.isArray(value) || value.length > 3) return null
  const tags = [...new Set(value)]
  return tags.every((t) => typeof t === 'string' && serviceTags.includes(t)) ? (tags as string[]) : null
}
// A paper counts as expired from the day after its last valid day.
export function expiryState(expiry: Expiry | undefined | null, now: number) {
  const day = today(now)
  const soon = today(now + reminderDays * dayMs)
  const expired: DatedKind[] = []
  const expiring: DatedKind[] = []
  for (const kind of datedKinds) {
    const value = expiry?.[kind]
    if (!value) continue
    if (value < day) expired.push(kind)
    else if (value <= soon) expiring.push(kind)
  }
  return { expired, expiring }
}
export function expiryNote(expiry: Expiry | undefined | null, now: number) {
  const { expired, expiring } = expiryState(expiry, now)
  if (expired.length) return expired.map((k) => dateLabels[k]).join('、') + '已过期'
  if (expiring.length) return expiring.map((k) => dateLabels[k] + ' ' + expiry?.[k]).join('、') + ' 到期'
  return ''
}

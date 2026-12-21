import { message, request, toast } from '../../services/api'
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { choosePhoto, uploadAll, uploadPhoto } from '../../services/upload'
import { serviceTags, datedKinds, dateLabels, photoLabels, today } from '../../shared/domain/documents'
import { normalizePlate } from '../../shared/domain/vehicle'
import type { ChangeRequest, Profile } from '../../shared/contracts/orders'

const uploaded: Record<string, string> = {}
// The vehicle fields as the profile stands. Seats stay 0 when never registered, so they are only
// sent when the driver picks a number.
function vehicleFields(p: Profile) {
  return { plate: p.plate, model: p.model, seats: p.seats || 0 }
}
// What the driver asked to change, or an error to show. Uses the same plate rule as the server.
export function changeRequest(
  p: Profile,
  form: {
    plate: string
    model: string
    seats: number
    photos: Record<string, string>
    expiry: Record<string, string>
  },
  now = Date.now(),
): { error?: string; change?: Pick<ChangeRequest, 'plate' | 'model' | 'seats'> } {
  const plate = form.plate.trim() ? normalizePlate(form.plate) : ''
  if (!plate) return { error: '请检查车牌号，例如吉H12345' }
  const model = form.model.trim()
  if (model.length < 2 || model.length > 50) return { error: '请填写车辆品牌和型号' }
  const day = today(now)
  const past = datedKinds.find((k) => form.expiry[k] && form.expiry[k] < day)
  if (past) return { error: dateLabels[past] + '已过期，请重新选择有效期' }
  const change = {
    ...(plate !== p.plate ? { plate } : {}),
    ...(model !== p.model ? { model } : {}),
    ...(form.seats && form.seats !== (p.seats || 0) ? { seats: form.seats } : {}),
  }
  const photos = Object.keys(form.photos).filter((k) => form.photos[k]).length
  const dates = Object.keys(form.expiry).filter((k) => form.expiry[k]).length
  if (!Object.keys(change).length && !photos && !dates) return { error: '资料没有变化' }
  return { change }
}
// Driver profile: photo and service tags save at once; vehicle details and papers go to staff review.
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
    ready: false,
    busy: false,
    error: '',
    profile: null as Profile | null,
    serviceTags,
    chosen: {} as Record<string, boolean>,
    dateLabels,
    photoLabels,
    datedKinds: [...datedKinds],
    states: {} as Record<string, string>,
    editing: false,
    plate: '',
    model: '',
    seats: 5,
    seatOptions: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    photos: {} as Record<string, string>,
    expiry: {} as Record<string, string>,
  },
  onShow() {
    syncTheme(this)
    void this.load()
  },
  async load() {
    this.setData({ error: '' })
    try {
      const p = await request('profile', {})
      const states: Record<string, string> = {}
      for (const k of p.papers.expired) states[k] = '已过期'
      for (const k of p.papers.expiring) states[k] = '即将到期'
      this.setData({
        ready: true,
        profile: p,
        states,
        chosen: Object.fromEntries(p.tags.map((t) => [t, true])),
        // Picking a photo hides and re-shows the page; keep the driver's unsaved edits.
        ...(this.data.editing ? {} : vehicleFields(p)),
      })
    } catch (e) {
      this.setData({ error: message(e) })
    }
  },
  async avatar() {
    const path = await choosePhoto()
    if (!path || this.data.busy) return
    await this.save(async () => {
      await request('updateProfile', { avatar: await uploadPhoto(path, 'avatar') })
      toast('头像已更新')
    })
  },
  async tag(e: WechatMiniprogram.TouchEvent) {
    const tag = String(e.currentTarget.dataset.tag)
    const chosen = { ...this.data.chosen, [tag]: !this.data.chosen[tag] }
    const tags = serviceTags.filter((t) => chosen[t])
    if (tags.length > 3) return toast('最多选择 3 个服务标签')
    await this.save(() => request('updateProfile', { tags }))
  },
  // Opening or cancelling starts from the saved profile; a pending change is reviewed first.
  edit() {
    const p = this.data.profile
    if (this.data.busy || !p || (p.pending && !this.data.editing)) return
    this.setData({ editing: !this.data.editing, photos: {}, expiry: {}, error: '', ...vehicleFields(p) })
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ [String(e.currentTarget.dataset.field)]: e.detail.value })
  },
  seat(e: WechatMiniprogram.PickerChange) {
    this.setData({ seats: this.data.seatOptions[Number(e.detail.value)] || 5 })
  },
  photo(e: WechatMiniprogram.CustomEvent<{ kind: string; path: string }>) {
    this.setData({ photos: { ...this.data.photos, [e.detail.kind]: e.detail.path } })
  },
  date(e: WechatMiniprogram.CustomEvent<{ kind: string; value: string }>) {
    this.setData({ expiry: { ...this.data.expiry, [e.detail.kind]: e.detail.value } })
  },
  async submit() {
    const p = this.data.profile
    if (!p || this.data.busy) return
    const checked = changeRequest(p, this.data)
    if (!checked.change) return this.setData({ error: checked.error })
    const change = checked.change
    await this.save(async () => {
      const photos = await uploadAll(this.data.photos, uploaded)
      await request('requestChange', { ...change, photos, expiry: this.data.expiry })
      this.setData({ editing: false })
      toast('已提交，等待审核')
    })
  },
  async save(work: () => Promise<unknown>) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    try {
      await work()
      await this.load()
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
})

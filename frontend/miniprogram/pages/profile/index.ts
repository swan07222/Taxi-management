import { message, request, toast } from '../../services/api'
import { typeScale } from '../../services/display'
import { choosePhoto, uploadAll, uploadPhoto } from '../../services/upload'
import { serviceTags, datedKinds, dateLabels, photoLabels } from '../../shared/domain/documents'
import type { Profile } from '../../shared/contracts/orders'

const uploaded: Record<string, string> = {}
// Driver profile: photo and service tags save at once; vehicle details and papers go to staff review.
Page({
  data: {
    font: typeScale(),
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
        ...(this.data.editing ? {} : { plate: p.plate, model: p.model, seats: p.seats || 5 }),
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
  edit() {
    this.setData({ editing: !this.data.editing, photos: {}, expiry: {}, error: '' })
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
    if (!p) return
    await this.save(async () => {
      const photos = await uploadAll(this.data.photos, uploaded)
      await request('requestChange', {
        ...(this.data.plate !== p.plate ? { plate: this.data.plate } : {}),
        ...(this.data.model !== p.model ? { model: this.data.model } : {}),
        ...(this.data.seats !== p.seats ? { seats: this.data.seats } : {}),
        photos,
        expiry: this.data.expiry,
      })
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

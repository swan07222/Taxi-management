import { typeScale, driverTheme, paintChrome } from '../../services/display'
import type { Detail, History, Session } from '../../shared/contracts/orders'
import { request, simulator, toast, message, now } from '../../services/api'
import { call } from '../../services/device'
import { canContact } from '../passenger/view'
import { config } from '../../config'
import { labels } from '../../shared/domain/dispatch'
import { yuan } from '../../shared/domain/fare'
import { driverSteps } from '../../services/guide'
import { forget, preferredRole, signIn, switchRole } from '../../services/session'

const sections: Record<string, string> = {
  personal: '乘客资料',
  jobs: '接单记录',
  guide: '接单帮助',
  detail: '行程详情',
  settings: '设置',
  help: '叫车帮助',
  history: '我的行程',
  feedback: '意见反馈',
  service: '服务协议',
  privacy: '隐私政策',
}
// How each trip reads in the history list: finished well, ended without a ride, or under complaint.
function tone(o: History & { complained?: boolean }) {
  if (o.complained) return 'danger'
  if (o.status === 'completed') return 'success'
  if (o.status === 'cancelled' || o.status === 'expired') return 'muted'
  return 'active'
}
const passengerHelp = [
  { title: '在哪里上车？', text: '拖动地图对准上车点，也可以点「更改」搜索地点。目的地可不填。' },
  { title: '如何联系司机？', text: '接单后点「联系司机」。上车前请核对车牌号。' },
  { title: '一直没有司机接单怎么办？', text: '本次叫车超时后可更改上车点或重新叫车。' },
  {
    title: '紧急情况怎么办？',
    text: '叫车前或行程中都可以点地图上的 SOS，选择通知平台并拨打 110，或仅通知平台。确认后立即发送求助，获取定位后会尝试补充位置。',
  },
  { title: '物品遗落在车上怎么办？', text: '下车后 24 小时内，在「我的行程」打开这次行程，点「联系司机」。' },
]
// Device preferences live in storage and can change on other pages, so read them on every show.
function preferences() {
  return {
    navMode: (wx.getStorageSync('nav-mode') || 'map') as string,
    voice: wx.getStorageSync('driver-sound') !== false,
    notify: wx.getStorageSync('notify-off') !== true,
    holidayEnabled: wx.getStorageSync('holiday-off') !== true,
  }
}
Page({
  data: {
    font: typeScale(),
    ready: false,
    error: '',
    detailId: '',
    detail: null as Detail | null,
    detailTime: '',
    detailStatus: '',
    fareLines: [] as { label: string; amount: string }[],
    fareTotal: '',
    tripText: '',
    canContact: false,
    ...preferences(),
    showGreeting: false,
    driverDark: false,
    autoNight: false,
    canSwap: false,
    help: passengerHelp,
    page: '',
    role: 'passenger',
    phone: '',
    driverName: '',
    nickname: '',
    draftNickname: '',
    plate: '',
    count: 0,
    papersNote: '',
    isDriver: false,
    application: '',
    message: '',
    more: false,
    busy: false,
    resettable: !!simulator,
    version: wx.getAccountInfoSync().miniProgram.version || (simulator ? '本地演示' : '体验版'),
    privacyPolicy:
      config.privacyPolicy ||
      (simulator
        ? '本地演示使用示例位置和账号。演示行程和反馈保存在本机，可在「我的」中重置。'
        : '隐私政策暂时无法加载。'),
    agreement:
      config.agreement ||
      (simulator
        ? '本地演示仅用于体验叫车流程。演示数据保存在本机，不会向真实司机派单。'
        : '协议暂时无法加载，请稍后重试。'),
    steps: driverSteps,
    items: [] as {
      createdAt: number
      id: string
      name: string
      label: string
      tone: string
      time: string
      end: string
      fare: string
    }[],
  },
  onLoad({ page, id }) {
    const section = page && Object.prototype.hasOwnProperty.call(sections, page) ? page : ''
    this.setData({ page: section, detailId: id || '' })
    wx.setNavigationBarTitle({ title: sections[section] || '我的' })
  },
  onShow() {
    this.setData(preferences())
    if (!this.data.ready || !this.data.page) void this.load()
  },
  async load() {
    this.setData({ error: '' })
    try {
      if (!['privacy', 'service'].includes(this.data.page)) {
        const s = await signIn()
        if (!s.verified) return wx.reLaunch({ url: '/pages/entry/index' })
        this.fill(s)
      }
      if (this.data.page === 'detail') {
        const detail = await request('get', { id: this.data.detailId })
        this.setData({
          detail,
          detailTime: new Date(detail.createdAt).toLocaleString('zh-CN'),
          detailStatus: labels[detail.status],
          canContact: canContact(detail, now()),
          fareLines: detail.trip
            ? detail.trip.fare.lines.map((l) => ({ label: l.label, amount: yuan(l.amount) }))
            : [],
          fareTotal: detail.trip ? yuan(detail.trip.fare.total) : '',
          tripText: detail.trip
            ? (detail.trip.meters / 1000).toFixed(1) +
              ' 公里 · ' +
              Math.max(1, Math.round(detail.trip.seconds / 60)) +
              ' 分钟'
            : '',
        })
      }
      this.setData({ ready: true })
      if (this.data.page === 'history' || this.data.page === 'jobs') await this.history()
    } catch (e) {
      this.setData({ ready: false, error: message(e) })
    }
  },
  fill(s: Session) {
    const role = s.driver
      ? !simulator && (s.driver.online || s.driverOrder)
        ? 'driver'
        : preferredRole()
      : 'passenger'
    const a = s.application
    const preference = wx.getStorageSync('driver-theme')
    const driverDark = role === 'driver' && driverTheme(preference) === 'dark'
    paintChrome(driverDark)
    this.setData({
      role,
      driverDark,
      showGreeting: !s.driverOrder && !s.passengerOrder && !s.driver?.online,
      autoNight: preference === 'auto',
      canSwap: !!simulator || (!s.driverOrder && !s.passengerOrder && !s.driver?.online),
      phone: s.phone,
      nickname: s.nickname || '乘客',
      draftNickname: s.nickname || '',
      isDriver: !!s.driver,
      driverName: s.driver?.name || '',
      plate: s.driver?.plate || '',
      count: s.driver?.count || 0,
      papersNote: s.driver?.papers?.expired.length
        ? '证照已过期'
        : s.driver?.papers?.expiring.length
          ? '证照即将到期'
          : '',
      application: s.driver ? '已通过' : a ? (a.status === 'pending' ? '审核中' : '未通过') : '',
    })
  },
  changeNickname(e: WechatMiniprogram.Input) {
    this.setData({ draftNickname: e.detail.value, error: '' })
  },
  async saveNickname() {
    if (this.data.busy) return
    const nickname = this.data.draftNickname.trim()
    if (nickname.length > 20 || /[0-9]{5,}/.test(nickname))
      return this.setData({ error: '昵称最多 20 个字，不能包含手机号' })
    this.setData({ busy: true, error: '' })
    try {
      await request('nickname', { nickname })
      this.setData({ nickname: nickname || '乘客', draftNickname: nickname })
      toast('称呼已保存')
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
  profile() {
    wx.navigateTo({ url: '/pages/profile/index' })
  },
  open(e: WechatMiniprogram.TouchEvent) {
    const page = String(e.currentTarget.dataset.page || '')
    if (page && sections[page]) wx.navigateTo({ url: '/pages/account/index?page=' + page })
  },
  detailPage(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({
      url: '/pages/account/index?page=detail&id=' + encodeURIComponent(e.currentTarget.dataset.id),
    })
  },
  // 联系司机 after drop-off, for a day, mainly for things left in the car.
  async contact() {
    const detail = this.data.detail
    if (!detail || this.data.busy) return
    this.setData({ busy: true })
    try {
      const { phone, masked } = await request('contact', { id: detail.id })
      if (masked) toast('已为你分配隐私号，通话可能被录音')
      call(phone)
    } catch (e) {
      toast(message(e))
      if (!canContact(detail, now())) this.setData({ canContact: false })
    } finally {
      this.setData({ busy: false })
    }
  },
  setTheme(preference: 'light' | 'dark' | 'auto') {
    wx.setStorageSync('driver-theme', preference)
    const driverDark = driverTheme(preference) === 'dark'
    this.setData({ autoNight: preference === 'auto', driverDark })
    paintChrome(driverDark)
  },
  toggleNav() {
    const navMode = this.data.navMode === 'inapp' ? 'map' : 'inapp'
    wx.setStorageSync('nav-mode', navMode)
    this.setData({ navMode })
  },
  toggleVoice() {
    const voice = !this.data.voice
    wx.setStorageSync('driver-sound', voice)
    this.setData({ voice })
  },
  toggleHoliday() {
    const holidayEnabled = !this.data.holidayEnabled
    wx.setStorageSync('holiday-off', !holidayEnabled)
    this.setData({ holidayEnabled })
  },
  toggleNotify() {
    const notify = !this.data.notify
    wx.setStorageSync('notify-off', !notify)
    this.setData({ notify })
  },
  center() {
    wx.navigateTo({ url: '/pages/center/index' })
  },
  service() {
    wx.navigateTo({ url: '/pages/help/index' })
  },
  toggleNight() {
    this.setTheme(this.data.autoNight ? 'light' : 'auto')
  },
  toggleDark() {
    this.setTheme(this.data.driverDark ? 'light' : 'dark')
  },
  permissions() {
    wx.openSetting({})
  },
  back() {
    wx.navigateBack()
  },
  apply() {
    wx.navigateTo({ url: '/pages/apply/index' })
  },
  swap() {
    switchRole(this.data.role === 'driver' ? 'passenger' : 'driver')
  },
  async history() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '' })
    try {
      const last = this.data.items[this.data.items.length - 1]
      const rows = await request('history', {
        ...(this.data.page === 'jobs' ? { driver: true } : {}),
        ...(last ? { before: { createdAt: last.createdAt, id: last.id } } : {}),
      })
      this.setData({
        more: rows.length === 20,
        items: [
          ...this.data.items,
          ...rows.map((o) => ({
            id: o._id,
            createdAt: o.createdAt,
            name: o.pickupAddress,
            label: labels[o.status],
            tone: tone(o),
            time: new Date(o.createdAt).toLocaleString('zh-CN'),
            end: o.destinationAddress || '',
            fare: o.status === 'completed' && typeof o.fare?.total === 'number' ? yuan(o.fare.total) : '',
          })),
        ],
      })
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ message: e.detail.value, error: '' })
  },
  async send() {
    const content = this.data.message.trim()
    if (this.data.busy) return
    if (!content) return this.setData({ error: '请先填写反馈内容' })
    this.setData({ busy: true, error: '' })
    try {
      await request('feedback', { content })
      this.setData({ message: '' })
      this.back()
      toast('感谢您的反馈')
    } catch (e) {
      this.setData({ error: message(e) })
    } finally {
      this.setData({ busy: false })
    }
  },
  async logout() {
    const answer = await wx.showModal({ title: '退出登录', content: '下次打开时需要重新登录。' })
    if (!answer.confirm) return
    try {
      const s = await signIn()
      if (s.driverOrder || s.passengerOrder) return toast('请先完成当前订单')
      if (s.driver?.online) await request('duty', { online: false })
      forget()
      wx.reLaunch({ url: '/pages/entry/index' })
    } catch (e) {
      toast(message(e))
    }
  },
  async deleteAccount() {
    const first = await wx.showModal({
      title: '注销账号',
      content:
        '注销后将删除您的手机号绑定、司机资料，以及您写下的反馈、评价和投诉内容，且无法恢复。历史行程只保留费用和大致地点，不含个人信息。',
      confirmText: '继续注销',
      confirmColor: '#c4342b',
    })
    if (!first.confirm) return
    const second = await wx.showModal({
      title: '确认注销？',
      content: '此操作不可撤销。',
      confirmText: '确认注销',
      confirmColor: '#c4342b',
    })
    if (!second.confirm) return
    try {
      await request('deleteAccount', {})
      forget()
      wx.reLaunch({ url: '/pages/entry/index' })
      toast('账号已注销')
    } catch (e) {
      toast(message(e))
    }
  },
  reset() {
    wx.showModal({
      title: '重置演示数据？',
      content: '清除本机的模拟行程、反馈和登录状态。',
      confirmText: '重置',
      success: ({ confirm }) => {
        if (confirm) {
          simulator?.reset()
          wx.reLaunch({ url: '/pages/entry/index' })
        }
      },
    })
  },
})

// Sign-in: privacy consent, WeChat login, then SMS phone binding. Routes each user to their side.
import { configured, message, request, simulator, toast } from '../../services/api'
import { goHome, signIn } from '../../services/session'
import { validPhone } from '../../services/dispatch'

type PrivacyReply = (answer: { event: 'agree' | 'disagree'; buttonId?: string }) => void
let consent: PrivacyReply | undefined
let timer: number | undefined

Page({
  data: {
    view: 'loading', // loading | privacy | bind | error | signedOut
    error: '',
    phone: '',
    code: '',
    agreed: false,
    wait: 0,
    busy: false,
  },
  onLoad() {
    if (!simulator)
      wx.onNeedPrivacyAuthorization((resolve) => {
        consent = resolve as unknown as PrivacyReply
        this.setData({ view: 'privacy' })
      })
  },
  onShow() {
    void this.start()
  },
  onUnload() {
    clearInterval(timer)
  },
  async start() {
    if (!configured) return this.setData({ view: 'error', error: '平台尚未配置' })
    if (wx.getStorageSync('signedOut')) return this.setData({ view: 'signedOut' })
    this.setData({ view: 'loading' })
    try {
      const s = await signIn()
      if (s.verified) await goHome(s)
      else this.setData({ view: 'bind' })
    } catch (e) {
      this.setData({ view: 'error', error: message(e) })
    }
  },
  login() {
    wx.removeStorageSync('signedOut')
    void this.start()
  },
  agree() {
    consent?.({ event: 'agree', buttonId: 'consent' })
    this.setData({ view: 'loading' })
  },
  decline() {
    consent?.({ event: 'disagree' })
    this.setData({ view: 'error', error: '使用叫车服务前需要同意隐私保护指引' })
  },
  privacyGuide() {
    wx.openPrivacyContract({})
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ [String(e.currentTarget.dataset.field)]: e.detail.value })
  },
  toggleAgree() {
    this.setData({ agreed: !this.data.agreed })
  },
  read(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: '/pages/account/index?page=' + e.currentTarget.dataset.page })
  },
  async send() {
    const { phone, wait, busy } = this.data
    if (wait || busy) return
    if (!validPhone(phone)) return toast('请输入正确的手机号')
    this.setData({ busy: true })
    try {
      const { resendAfter } = await request('sendCode', { phone })
      this.countdown(resendAfter)
      toast(simulator ? '演示模式验证码：123456' : '验证码已发送')
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
  countdown(seconds: number) {
    clearInterval(timer)
    this.setData({ wait: seconds })
    timer = setInterval(() => {
      const wait = this.data.wait - 1
      this.setData({ wait: Math.max(0, wait) })
      if (wait <= 0) clearInterval(timer)
    }, 1000) as unknown as number
  },
  async bind() {
    const { phone, code, agreed, busy } = this.data
    if (busy) return
    if (!validPhone(phone)) return toast('请输入正确的手机号')
    if (!/^\d{6}$/.test(code)) return toast('请输入 6 位验证码')
    if (!agreed) return toast('请先阅读并同意服务协议和隐私政策')
    this.setData({ busy: true })
    try {
      await request('bindPhone', { phone, code })
    } catch (e) {
      toast(message(e))
      return this.setData({ busy: false })
    }
    // Bound: from here on a failure only needs 重试 of sign-in and navigation, never the SMS code.
    this.setData({ busy: false })
    await this.start()
  },
})

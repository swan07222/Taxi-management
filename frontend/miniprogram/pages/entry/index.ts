import { isDark, pageStyle, syncTheme } from '../../services/display'
// Sign-in: privacy consent, WeChat login, then SMS phone binding. Routes each user to their side.
import { codeOf, configured, message, request, simulator, toast } from '../../services/api'
import { config } from '../../config'
import { choose } from '../../services/location'
import { stagePickup, goHome, signIn } from '../../services/session'
import { validPhone } from '../../shared/domain/dispatch'

type PrivacyReply = (answer: { event: 'agree' | 'disagree'; buttonId?: string }) => void
// Keep pending callbacks and the SMS timer scoped to the page that requested them. `before` is the
// screen the privacy prompt covered, so answering it returns there instead of to the splash.
type EntryState = { consent?: PrivacyReply; timer?: number; before?: string }
const entries = new WeakMap<object, EntryState>()
// WeChat exposes one application-wide privacy handler without an unregister API.
let privacy: { owner: object; show: (reply: PrivacyReply) => void } | undefined
let reopening = false
const entryRoute = 'pages/entry/index'
export function requestPrivacy(resolve: unknown) {
  const reply = resolve as PrivacyReply
  if (privacy) return privacy.show(reply)
  // The prompt can only be answered on the sign-in page. Decline this call, then reopen sign-in,
  // which asks again and returns the user to their home page once they agree.
  reply({ event: 'disagree' })
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
  if (reopening || pages.some((p) => p.route === entryRoute)) return
  reopening = true
  wx.reLaunch({
    url: '/' + entryRoute,
    complete: () => {
      reopening = false
    },
  })
}
// The server's "请 N 秒后再获取验证码" reply, as the seconds left; 0 when it is another refusal.
export function resendWait(e: unknown) {
  if (codeOf(e) !== 'RATE_LIMITED') return 0
  const seconds = Number(/(\d+)\s*秒/.exec(message(e))?.[1])
  return Number.isInteger(seconds) && seconds > 0 && seconds <= 3600 ? seconds : 0
}

Page({
  data: {
    view: 'loading', // loading | privacy | bind | error | signedOut
    font: pageStyle(),
    dark: isDark(),
    error: '',
    invalid: '',
    sending: false,
    choosing: false,
    renewal: false,
    phone: '',
    code: '',
    agreed: false,
    chosenPickup: '',
    wait: 0,
    busy: false,
  },
  onLoad() {
    stagePickup(null)
    const state: EntryState = {}
    entries.set(this, state)
    if (!simulator) {
      privacy = {
        owner: this,
        show: (reply) => {
          state.consent = reply
          if (this.data.view !== 'privacy') state.before = this.data.view
          this.setData({ view: 'privacy' })
        },
      }
      wx.onNeedPrivacyAuthorization(requestPrivacy)
    }
  },
  onShow() {
    syncTheme(this)
    if (this.data.view === 'loading' && !this.data.busy) void this.start()
  },
  onUnload() {
    clearInterval(entries.get(this)?.timer)
    entries.delete(this)
    if (privacy?.owner === this) privacy = undefined
  },
  async start() {
    if (!configured) return this.setData({ view: 'error', error: '服务暂不可用，请稍后再试' })
    if (wx.getStorageSync('signedOut')) return this.setData({ view: 'signedOut' })
    this.setData({ view: 'loading', error: '', busy: true })
    try {
      const s = await signIn()
      if (!entries.has(this)) return
      if (s.verified) await goHome(s)
      else this.setData({ view: 'bind', renewal: !!s.needsConsent, agreed: false, error: '' })
    } catch (e) {
      if (entries.has(this) && this.data.view !== 'error') this.setData({ view: 'error', error: message(e) })
    } finally {
      if (entries.has(this)) this.setData({ busy: false })
    }
  },
  login() {
    wx.removeStorageSync('signedOut')
    void this.start()
  },
  // A prompt raised from the SMS form (for example by 先选上车点) goes back to that form.
  agree() {
    const state = entries.get(this)
    const back = state?.before === 'bind'
    state?.consent?.({ event: 'agree', buttonId: 'consent' })
    if (state) state.consent = state.before = undefined
    this.setData({ view: back ? 'bind' : 'loading' })
  },
  decline() {
    const state = entries.get(this)
    const back = state?.before === 'bind'
    state?.consent?.({ event: 'disagree' })
    if (state) state.consent = state.before = undefined
    const error = '使用叫车服务前需要同意隐私保护指引'
    this.setData(back ? { view: 'bind', error } : { view: 'error', error })
  },
  privacyGuide() {
    wx.openPrivacyContract({})
  },
  input(e: WechatMiniprogram.Input) {
    this.setData({ error: '', invalid: '', [String(e.currentTarget.dataset.field)]: e.detail.value })
  },
  async selectPickup() {
    if (this.data.busy) return
    this.setData({ busy: true, choosing: true })
    try {
      const point = await choose()
      if (entries.has(this) && point?.name) {
        stagePickup(point)
        this.setData({ chosenPickup: point.name })
      }
    } catch (e) {
      if (!String((e as { errMsg?: string }).errMsg).includes('cancel')) toast('暂时无法选点，登录后可重试')
    } finally {
      if (entries.has(this)) this.setData({ busy: false, choosing: false })
    }
  },
  toggleAgree() {
    if (this.data.busy) return
    this.setData({ error: '', agreed: !this.data.agreed })
  },
  read(e: WechatMiniprogram.TouchEvent) {
    wx.navigateTo({ url: '/pages/account/index?page=' + e.currentTarget.dataset.page })
  },
  async send() {
    const { phone, wait, busy } = this.data
    if (wait || busy) return
    if (!validPhone(phone)) return this.setData({ invalid: 'phone', error: '请检查手机号码' })
    if (!this.data.agreed) return this.setData({ error: '请先阅读并同意服务协议和隐私政策' })
    this.setData({ busy: true, sending: true, error: '' })
    try {
      const { resendAfter } = await request('sendCode', {
        phone,
        agreed: true,
        termsVersion: config.termsVersion,
      })
      if (!entries.has(this)) return
      this.countdown(resendAfter)
      toast(simulator ? '演示模式验证码：123456' : '验证码已发送')
    } catch (e) {
      if (!entries.has(this)) return
      this.setData({ error: message(e) })
      // Told to wait (for example after reopening this page): count that wait down on the button.
      const seconds = resendWait(e)
      if (seconds) this.countdown(seconds)
    } finally {
      if (entries.has(this)) this.setData({ busy: false, sending: false })
    }
  },
  countdown(seconds: number) {
    const state = entries.get(this)
    if (!state) return
    clearInterval(state.timer)
    const until = Date.now() + seconds * 1000
    this.setData({ wait: seconds })
    state.timer = setInterval(() => {
      const wait = Math.ceil((until - Date.now()) / 1000)
      this.setData({ wait: Math.max(0, wait) })
      if (wait <= 0) clearInterval(state.timer)
    }, 1000) as unknown as number
  },
  async bind() {
    const { phone, code, agreed, busy, renewal } = this.data
    if (busy) return
    if (!renewal && !validPhone(phone)) return this.setData({ invalid: 'phone', error: '请检查手机号码' })
    if (!renewal && !/^\d{6}$/.test(code))
      return this.setData({ invalid: 'code', error: '请输入 6 位验证码' })
    if (!agreed) return this.setData({ error: '请先阅读并同意服务协议和隐私政策' })
    this.setData({ busy: true })
    try {
      const terms = { agreed, termsVersion: config.termsVersion }
      if (renewal) await request('acceptTerms', terms)
      else await request('bindPhone', { phone, code, ...terms })
    } catch (e) {
      if (entries.has(this)) this.setData({ busy: false, error: message(e) })
      return
    }
    // Bound: from here on a failure only needs 重试 of sign-in and navigation, never the SMS code.
    if (!entries.has(this)) return
    this.setData({ busy: false })
    await this.start()
  },
})

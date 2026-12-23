// 帮助与客服: staff-maintained FAQ, the service hotline, and the user's complaints and appeals.
import { current, preferredRole } from '../../services/session'
import { isDark, pageStyle, syncTheme } from '../../services/display'
import { request, toast, message, simulator } from '../../services/api'
import { ticketKinds, ticketStatuses, faultLabels } from '../../shared/domain/quality'
import type { TicketView } from '../../shared/contracts/orders'

// Passengers see plain words; "待分派" is the staff queue's term.
const statusText: Record<string, string> = { ...ticketStatuses, open: '待处理' }
const statusTone: Record<string, string> = {
  open: 'warn',
  assigned: 'warn',
  resolved: 'done',
  closed: 'muted',
}
// The side the user is working on now, decided like the account hub: a trip or shift in progress
// wins over the saved preference. Read on every show, never once when the page code loads.
export function driverSide() {
  const s = current()
  if (!s?.driver) return false
  if (!simulator && (s.driver.online || s.driverOrder)) return true
  return preferredRole() === 'driver'
}
// When 客服 answers. Shown beside the hotline so nobody calls outside it.
export const serviceHours = '9:00-17:00'
function day(ms: number) {
  const d = new Date(ms + 8 * 3600000)
  return d.toISOString().slice(5, 16).replace('T', ' ')
}
Page({
  data: {
    font: pageStyle(),
    dark: isDark(),
    ready: false,
    driver: false,
    error: '',
    busy: false,
    faq: [] as { q: string; a: string }[],
    open: -1,
    hotline: '',
    serviceHours,
    tickets: [] as Record<string, unknown>[],
    // The FAQ still helps when only the complaint list fails, so that failure stays inside its section.
    ticketsError: '',
    appealing: '',
    appeal: '',
  },
  onShow() {
    syncTheme(this)
    const driver = driverSide()
    if (driver !== this.data.driver) this.setData({ driver })
    void this.load()
  },
  async load() {
    this.setData({ error: '' })
    try {
      const [help, tickets] = await Promise.all([
        request('help', {}),
        request('tickets', {}).then(
          (rows) => ({ rows, error: '' }),
          (e: unknown) => ({ rows: null as TicketView[] | null, error: message(e) }),
        ),
      ])
      this.setData({
        ready: true,
        ticketsError: tickets.error,
        faq: help.faq,
        hotline: help.hotline,
        tickets: (tickets.rows || []).map((t) => ({
          id: t.id,
          title: (t.mine ? '' : '关于我的') + ticketKinds[t.kind] + (t.category ? ' · ' + t.category : ''),
          status: statusText[t.status] || ticketStatuses[t.status],
          tone: statusTone[t.status] || 'muted',
          time: day(t.createdAt),
          content: t.content,
          result: t.resolution
            ? t.resolution +
              (t.fault ? '（' + faultLabels[t.fault] + '）' : '') +
              (t.deduction ? '，扣 ' + t.deduction + ' 分' : '')
            : '',
          canAppeal: !!t.canAppeal,
        })),
      })
    } catch (e) {
      this.setData({ error: message(e) })
    }
  },
  toggle(e: WechatMiniprogram.TouchEvent) {
    const i = Number(e.currentTarget.dataset.i)
    this.setData({ open: this.data.open === i ? -1 : i })
  },
  callHotline() {
    if (!this.data.hotline) return
    if (simulator) return toast('演示模式不会拨打电话')
    wx.makePhoneCall({ phoneNumber: this.data.hotline })
  },
  startAppeal(e: WechatMiniprogram.TouchEvent) {
    this.setData({ appealing: String(e.currentTarget.dataset.id), appeal: '' })
  },
  appealInput(e: WechatMiniprogram.Input) {
    this.setData({ appeal: e.detail.value })
  },
  cancelAppeal() {
    this.setData({ appealing: '' })
  },
  async sendAppeal() {
    if (this.data.busy) return
    const content = this.data.appeal.trim()
    if (content.length < 5) return toast('请说明申诉理由（至少 5 个字）')
    this.setData({ busy: true })
    try {
      await request('appeal', { ticketId: this.data.appealing, content })
      toast('申诉已提交，客服会复核')
      this.setData({ appealing: '' })
      await this.load()
    } catch (e) {
      toast(message(e))
    } finally {
      this.setData({ busy: false })
    }
  },
})

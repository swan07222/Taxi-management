// 帮助与客服: staff-maintained FAQ, the service hotline, and the user's complaints and appeals.
import { typeScale } from '../../services/display'
import { request, toast, message, simulator } from '../../services/api'
import { ticketKinds, ticketStatuses, faultLabels } from '../../shared/domain/quality'
import type { TicketView } from '../../shared/contracts/orders'

function day(ms: number) {
  const d = new Date(ms + 8 * 3600000)
  return d.toISOString().slice(5, 16).replace('T', ' ')
}
Page({
  data: {
    font: typeScale(),
    ready: false,
    error: '',
    busy: false,
    faq: [] as { q: string; a: string }[],
    open: -1,
    hotline: '',
    tickets: [] as Record<string, unknown>[],
    appealing: '',
    appeal: '',
  },
  onShow() {
    void this.load()
  },
  async load() {
    this.setData({ error: '' })
    try {
      const [help, tickets] = await Promise.all([
        request('help', {}),
        request('tickets', {}).catch(() => [] as TicketView[]),
      ])
      this.setData({
        ready: true,
        faq: help.faq,
        hotline: help.hotline,
        tickets: tickets.map((t) => ({
          id: t.id,
          title: (t.mine ? '' : '关于我的') + ticketKinds[t.kind] + (t.category ? ' · ' + t.category : ''),
          status: ticketStatuses[t.status],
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

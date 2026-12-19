// Pure presenter for the driver page. No wx calls here.
import { distance, Place } from '../../services/dispatch'
import type { Detail, Offer, Session } from '../../services/contract'
import { meters } from '../passenger/view'
import type { Phase } from './controller'

function age(createdAt: number, now: number) {
  const m = Math.floor((now - createdAt) / 60000)
  return m < 1 ? '刚刚' : m + ' 分钟前'
}
function remaining(expiresAt: number, now: number) {
  const s = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2)
}
export function present(input: {
  session: Session
  phase: Phase
  order: Detail | null
  offers: Offer[]
  spotlight: string
  current: Place | null
  updatedAt: number
  connection: string
  locationOff: boolean
  sound: boolean
  firstRun: boolean
  now: number
}) {
  const { session, phase, order, offers, spotlight, current, updatedAt, connection, now } = input
  const seconds = updatedAt ? Math.floor((Date.now() - updatedAt) / 1000) : -1
  const stale = seconds > 20
  const cards = offers.map((o) => ({
    id: o.id,
    pickup: o.pickup,
    destination: o.destination,
    distance: meters(o.meters),
    age: age(o.createdAt, now),
    remaining: remaining(o.expiresAt, now),
    ring: Math.round(
      (360 * Math.max(0, o.expiresAt - now)) / Math.max(1, o.expiresAt - o.createdAt),
    ),
  }))
  const status =
    phase === 'offline'
      ? { tone: 'idle', text: '未开始接单' }
      : input.locationOff
        ? { tone: 'warn', text: '无法定位，收不到叫车' }
        : connection
        ? { tone: 'warn', text: '网络断了，正在重连' }
        : { tone: 'live', text: '正在听单' }
  return {
    phase,
    ...status,
    meta: '范围 ' + meters(session.radius) + ' · 今日完成 ' + (session.driver?.count || 0) + ' 单',
    note:
      phase !== 'listening'
        ? ''
        : seconds < 0
          ? '正在查找…'
          : stale
            ? seconds + ' 秒未更新，请检查网络'
            : seconds < 2
              ? '刚刚更新'
              : seconds + ' 秒前更新',
    connection,
    locationOff: input.locationOff && phase === 'listening',
    offers: cards,
    focus: cards.find((c) => c.id === spotlight) || null,
    sound: input.sound,
    firstRun: input.firstRun,
    pickup: order?.pickup.name || '',
    destination: order?.destination?.name || '',
    away: order && current ? meters(distance(current, order.pickup)) : '',
    phone: order?.phone || '',
  }
}

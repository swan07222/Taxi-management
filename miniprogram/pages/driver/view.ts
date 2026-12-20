// Pure presenter for the driver page. No wx calls here.
import { distance, Place } from '../../services/dispatch'
import type { Detail, Offer, Session } from '../../services/contract'
import { cameraBounds } from '../../services/map-view'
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
  polling?: boolean
  firstRun: boolean
  now: number
}) {
  const { session, phase, order, offers, spotlight, current, updatedAt, connection, now } = input
  const seconds = updatedAt ? Math.floor((Date.now() - updatedAt) / 1000) : -1
  const stale = seconds > 45
  const separate = order && current && distance(current, order.pickup) > 25
  const cards = offers
    .filter((o) => o.expiresAt > now)
    .map((o) => ({
      id: o.id,
      pickup: o.pickup,
      destination: o.destination,
      distance: meters(o.meters),
      age: age(o.createdAt, now),
      remaining: o.id === spotlight ? remaining(o.expiresAt, now) : '',
    }))
  const called = offers.find((o) => o.id === spotlight && o.expiresAt > now)
  const at = called?.location && { ...called.location, name: called.pickup }
  const status = input.locationOff
    ? { tone: 'warn', text: '定位中断' }
    : phase === 'offline'
      ? { tone: 'idle', text: '已收车' }
      : connection
        ? { tone: 'warn', text: '正在重连' }
        : { tone: 'live', text: '正在听单' }
  return {
    phase,
    ...status,
    // Off duty the daily count has its own large card, so the status line leaves it out.
    meta:
      '范围 ' +
      meters(session.radius) +
      (phase === 'offline' ? '' : ' · 今日完成 ' + (session.driver?.count || 0) + ' 单'),
    today: session.driver?.count || 0,
    searching: seconds < 0,
    note:
      phase !== 'listening' || connection || input.locationOff
        ? ''
        : stale
          ? '正在刷新…'
          : input.polling
            ? '定时刷新中，请保持本页打开'
            : '请保持本页打开，锁屏可能错过叫车',
    connection,
    locationOff: input.locationOff,
    offers: cards,
    focus: cards.find((c) => c.id === spotlight) || null,
    // Kept apart from `focus`, whose countdown changes every second, so the map is not redrawn with it.
    focusMap: at
      ? {
          latitude: at.latitude,
          longitude: at.longitude,
          markers: [
            { id: 1, ...at, iconPath: '/assets/pickup.png', width: 28, height: 35 },
            ...(current && distance(current, at) > 25
              ? [{ id: 2, ...current, iconPath: '/assets/driver.png', width: 30, height: 30 }]
              : []),
          ],
          points: current && distance(current, at) > 25 ? cameraBounds(at, current) : [],
        }
      : null,
    sound: input.sound,
    firstRun: input.firstRun,
    pickup: order?.pickup.name || '',
    pickupPoint: order?.pickup || null,
    pickupMarkers: order
      ? [
          { id: 1, ...order.pickup, iconPath: '/assets/pickup.png', width: 28, height: 35 },
          ...(separate ? [{ id: 2, ...current, iconPath: '/assets/driver.png', width: 30, height: 30 }] : []),
        ]
      : [],
    pickupBounds: separate ? cameraBounds(order.pickup, current) : [],
    destination: order?.destination?.name || '',
    away: order && current ? meters(distance(current, order.pickup)) : '',
    phone: order?.phone || '',
  }
}

// Pure presenter for the driver page. No wx calls here.
import { distance, Place } from '../../shared/domain/dispatch'
import type { Detail, Offer, Session } from '../../shared/contracts/orders'
import { cameraBounds } from '../../services/map-view'
import { meters, upright } from '../passenger/view'
import { yuan } from '../../shared/domain/fare'
import { deadline, openOffers, restMinutes, type Phase } from './rules'
export function receipt(trip: NonNullable<Detail['trip']>) {
  return {
    distance: meters(trip.meters),
    minutes: Math.max(1, Math.round(trip.seconds / 60)) + ' 分钟',
    fare: yuan(trip.fare.total),
    lines: trip.fare.lines.map((l) => ({ label: l.label, amount: yuan(l.amount) })),
  }
}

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
  // Road route from the navigation service, drawn on the trip map.
  route?: { latitude: number; longitude: number }[]
  // Hours on duty without a break of 20 minutes or more.
  dutyHours?: number
  gpsAt?: number
  pausedAt?: number
  // A paper expired during the shift: the server refuses calls until it is updated.
  papersExpired?: boolean
  // WeChat location permission is off, as opposed to a slow or missing GPS fix.
  locationDenied?: boolean
}) {
  const { session, phase, order, offers, spotlight, current, updatedAt, connection, now } = input
  const expired = !!input.papersExpired || !!session.driver?.papers?.expired.length
  const seconds = updatedAt ? Math.floor((Date.now() - updatedAt) / 1000) : -1
  const stale = seconds > 45
  const separate = order && current && distance(current, order.pickup) > 25
  const cards = openOffers(offers, now).map((o) => ({
    id: o.id,
    pickup: o.pickup,
    destination: o.destination,
    distance: meters(o.meters),
    age: age(o.createdAt, now),
    remaining: remaining(deadline(o), now),
    // Share of the grab window still open, for the countdown bar.
    progress: Math.max(
      0,
      Math.min(
        100,
        Math.round(
          ((deadline(o) - now) /
            Math.max(
              1,
              Math.min(
                deadline(o) - o.createdAt,
                o.assignedUntil && o.answerSeconds ? o.answerSeconds * 1000 : Infinity,
              ),
            )) *
            100,
        ),
      ),
    ),
    urgent: deadline(o) - now <= 30000,
    estimate: o.estimate ? meters(o.estimate.meters) : '',
    note: o.note || '',
    // Assigned calls read 接单 and can be declined; open calls are grabbed.
    assigned: !!o.assignedUntil && o.assignedUntil > now,
  }))
  const called = offers.find((o) => o.id === spotlight && deadline(o) > now)
  const at = called?.location && { ...called.location, name: called.pickup }
  // Calls stop for expired papers, not for a lost connection, so the line says so.
  const blocked = !!input.papersExpired && phase === 'listening'
  const status = input.locationOff
    ? { tone: 'warn', text: input.locationDenied ? '定位未授权' : '定位中断' }
    : phase === 'offline'
      ? { tone: 'idle', text: '已收车' }
      : phase === 'paused'
        ? { tone: 'idle', text: '休息中' }
        : blocked
          ? { tone: 'warn', text: '证照已过期' }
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
      (phase === 'offline' || phase === 'paused'
        ? ''
        : ' · 今日完成 ' + (session.driver?.count || 0) + ' 单'),
    todayFare: session.driver?.dailyFare == null ? '—' : yuan(session.driver.dailyFare),
    todayKm: session.driver?.dailyMeters == null ? '—' : (session.driver.dailyMeters / 1000).toFixed(1),
    radius: meters(session.radius),
    gps: input.gpsAt ? '最近定位 ' + new Date(input.gpsAt).toTimeString().slice(0, 8) : '等待定位更新',
    gpsWaiting: !input.gpsAt,
    rest: input.pausedAt
      ? '已休息 ' +
        Math.max(0, Math.floor((Date.now() - input.pausedAt) / 60000)) +
        ' 分钟 · 建议至少 ' +
        restMinutes +
        ' 分钟'
      : '',
    today: session.driver?.count || 0,
    papers: expired
      ? '证照已过期，更新并通过审核后才能接单'
      : session.driver?.papers?.expiring.length
        ? '证照即将到期，请及时更新'
        : '',
    searching: seconds < 0,
    dutyPoint:
      (phase === 'listening' || phase === 'paused') && !input.locationOff && !connection && current
        ? {
            latitude: current.latitude,
            longitude: current.longitude,
            markers: [
              {
                id: 2,
                ...current,
                iconPath: '/assets/driver.png',
                width: 25,
                height: 44,
                anchor: { x: 0.5, y: 0.5 },
              },
            ],
          }
        : null,
    // On duty with expired papers: the papers card and a 收车 action replace the reconnect prompt.
    papersExpired: !!input.papersExpired && (phase === 'listening' || phase === 'paused'),
    note:
      phase !== 'listening' || connection || input.locationOff || blocked
        ? ''
        : stale
          ? '正在刷新…'
          : input.polling
            ? '定时刷新中，请保持本页打开'
            : '请保持本页打开，锁屏可能错过叫车',
    connection,
    locationOff: input.locationOff,
    locationDenied: !!input.locationDenied,
    offers: cards,
    focus: cards.find((c) => c.id === spotlight) || null,
    // Kept apart from `focus`, whose countdown changes every second, so the map is not redrawn with it.
    focusMap: at
      ? {
          latitude: at.latitude,
          longitude: at.longitude,
          markers: [
            { id: 1, ...at, iconPath: '/assets/pickup.png', width: 28, height: 35, ...upright },
            ...(current && distance(current, at) > 25
              ? [
                  {
                    id: 2,
                    ...current,
                    iconPath: '/assets/driver.png',
                    width: 25,
                    height: 44,
                    anchor: { x: 0.5, y: 0.5 },
                  },
                ]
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
          { id: 1, ...order.pickup, iconPath: '/assets/pickup.png', width: 28, height: 35, ...upright },
          ...(separate
            ? [
                {
                  id: 2,
                  ...current,
                  iconPath: '/assets/driver.png',
                  width: 25,
                  height: 44,
                  anchor: { x: 0.5, y: 0.5 },
                },
              ]
            : []),
        ]
      : [],
    pickupBounds: separate ? cameraBounds(order.pickup, current) : [],
    destination: order?.destination?.name || '',
    away: order && current ? meters(distance(current, order.pickup)) : '',
    phone: order?.phone || '',
    nickname: order?.nickname || '',
    passengerNote: order?.note || '',
    // From boarding on, the metered trip; before that the estimate for the passenger's destination.
    trip: order?.trip ? receipt(order.trip) : null,
    estimate: order?.estimate ? meters(order.estimate.meters) : '',
    tripMap:
      phase === 'riding' && current
        ? {
            latitude: current.latitude,
            longitude: current.longitude,
            markers: [
              {
                id: 2,
                ...current,
                iconPath: '/assets/driver.png',
                width: 25,
                height: 44,
                anchor: { x: 0.5, y: 0.5 },
              },
              ...(order?.destination
                ? [
                    {
                      id: 3,
                      ...order.destination,
                      iconPath: '/assets/pickup.png',
                      width: 28,
                      height: 35,
                      ...upright,
                    },
                  ]
                : []),
            ],
            points: order?.destination ? cameraBounds(order.destination, current) : [],
          }
        : null,
    // Its own key: the route changes on a replan, the markers on every position report.
    // Drawn on the pickup map before boarding and on the trip map after.
    tripRoute:
      (phase === 'riding' || phase === 'enRoute' || phase === 'waiting') && input.route?.length
        ? [{ points: input.route, color: '#ffce1f', width: 5, borderColor: '#785815', borderWidth: 1 }]
        : [],
    fatigue:
      (input.dutyHours || 0) >= 4
        ? '已连续出车 ' + Math.floor(input.dutyHours || 0) + ' 小时，请找安全地点停车休息 20 分钟'
        : '',
  }
}

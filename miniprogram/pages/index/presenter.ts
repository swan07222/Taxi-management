import { distance, labels, Place, Role } from '../../services/dispatch'
import type { Session, Detail, Offer } from '../../services/contract'
import { now, simulator } from '../../services/api'
const pins = [
  [50, 51],
  [22, 49],
  [78, 55],
  [35, 66],
  [78, 68],
]
function meters(n: number) {
  return n >= 1000 ? (n / 1000).toFixed(1) + ' 公里' : Math.round(n) + ' 米'
}
export function elapsed(then: number) {
  const seconds = Math.max(0, Math.floor((now() - then) / 1000))
  return Math.floor(seconds / 60) + ' 分 ' + ('0' + (seconds % 60)).slice(-2) + ' 秒'
}
export function present(
  session: Session,
  role: Role,
  order: Detail | null,
  offers: Offer[],
  pickup: Place | null,
  destination: Place | null,
  current: Place | null,
  available: number,
) {
  const passenger = role === 'passenger',
    online = !!session.driver?.online
  const state = order?.status || '',
    d = order?.driver
  const start = order?.pickup || pickup,
    car = passenger ? d?.location : current
  const [pinX, pinY] = pins[simulator?.places.findIndex((p) => p.name === start?.name) ?? -1] || pins[0]
  const center = start || current
  const markers = []
  if (start)
    markers.push({
      id: 1,
      ...start,
      iconPath: '/assets/pickup.png',
      width: 32,
      height: 40,
      callout: {
        content: start.name,
        display: 'ALWAYS',
        padding: 9,
        borderRadius: 9,
        color: '#145744',
        fontSize: 14,
      },
    })
  if (d?.location)
    markers.push({ id: 2, ...d.location, iconPath: '/assets/driver.png', width: 34, height: 34 })
  let title = '',
    primary = ''
  if (passenger) {
    title = order ? labels[order.status] : '出租车'
    if (state === 'pending') title = '正在为您呼叫附近出租车'
    if (state === 'expired') title = '暂时无人接单'
    if (state === 'completed') title = '您已上车，祝您一路顺风'
    if (order?.cancelBy === 'driver') title = '司机取消了订单'
    primary = !order
      ? '一键叫车'
      : state === 'completed'
        ? '返回首页'
        : state === 'cancelled' || state === 'expired'
          ? '重新叫车'
          : ''
  } else {
    title = order
      ? state === 'arrived'
        ? '等待乘客上车'
        : '前往上车点'
      : offers.length
        ? '附近有乘客叫车'
        : online
          ? '正在听单'
          : '未开始接单'
    primary = order
      ? state === 'arrived'
        ? '乘客已上车（完成）'
        : '已到达'
      : online
        ? '停止接单'
        : '开始接单'
  }
  return {
    role,
    state,
    primary,
    title,
    online,
    available,
    count: session.driver?.count || 0,
    canSwitch: !!simulator || (!!session.driver && !order && !online),
    blocked: session.blocked,
    verified: session.verified,
    pickup: start?.name || '请选择上车地点',
    destination: destination?.name || '',
    pinX,
    pinY,
    center,
    markers,
    points: start && car ? [start, car] : [],
    phone: passenger ? d?.phone || '' : order?.phone || '',
    driverName: d?.name || '',
    model: d?.model || '',
    plate: d?.plate || '',
    elapsed: order ? elapsed(order.createdAt) : '',
    distance: car && start ? meters(distance(car, start)) : '',
    reason: order?.reason || '',
    radius: meters(session.radius),
    announcement: session.announcement,
    offers: offers.map((o) => ({
      ...o,
      distance: meters(o.meters),
      minutes: Math.max(0, Math.floor((now() - o.createdAt) / 60000)),
    })),
  }
}

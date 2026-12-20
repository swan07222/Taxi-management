import { load, save, places, radius, offers, call, act, today, reset } from './demo'
import { active, eligible, distance, validPhone, Role } from './dispatch'
import type { Operations, Request } from './contract'
type Command = { [K in keyof Operations]: { action: K } & Operations[K][0] }[keyof Operations]
function execute(input: Command): unknown {
  const s = load(),
    d = s.driver,
    latest = s.orders[0]
  switch (input.action) {
    case 'login':
      return {
        uid: 'local',
        phone: s.verified ? '139****1234' : '',
        verified: s.verified,
        application: s.application ? { status: s.application, reason: '' } : null,
        blocked: false,
        driver: { ...d, count: today(s) },
        driverOrder: d.activeId,
        passengerOrder: latest && active(latest) ? latest.id : '',
        radius,
        announcement: '',
        city: '',
      }
    case 'get': {
      const order = s.orders.find((o) => o.id === input.id)
      if (!order) throw Error('未找到订单')
      return {
        ...order,
        driver: order.driverId ? { ...d, location: d.place } : undefined,
        phone: '139****1234',
      }
    }
    case 'availability':
      return { available: eligible(d, input.location, radius) ? 1 : 0 }
    case 'reverse': {
      const nearest = [...places].sort((a, b) => distance(a, input.location) - distance(b, input.location))[0]
      return { address: distance(nearest, input.location) < 400 ? nearest.name : '文化路附近' }
    }
    case 'sendCode':
      if (!validPhone(input.phone)) throw Error('请输入正确的手机号')
      return { resendAfter: 60 }
    case 'acceptTerms':
      return {}
    case 'bindPhone':
      if (!validPhone(input.phone)) throw Error('请输入正确的手机号')
      if (input.code !== '123456') throw Error('验证码不正确')
      save({ ...s, verified: true })
      return { phone: '139****1234' }
    case 'apply':
      save({ ...s, application: 'pending' })
      return { status: 'pending' }
    case 'duty':
      s.driver.online = input.online
      save(s)
      return {}
    case 'report':
      return {}
    case 'nearby':
      return offers(s).map((o) => ({
        id: o.id,
        pickup: o.pickup.name,
        destination: o.destination?.name || '',
        location: { latitude: o.pickup.latitude, longitude: o.pickup.longitude },
        meters: distance(o.pickup, d.place),
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
      }))
    case 'create':
      save({ ...s, pickup: input.pickup, destination: input.destination })
      call()
      return load().orders[0]
    case 'accept':
    case 'arrive':
    case 'complete':
    case 'cancel':
      act(input.id, input.action, input.action === 'cancel' ? input.reason : '')
      return load().orders[0]
    case 'history':
      return s.orders
        .filter(
          (o) =>
            !input.before ||
            o.createdAt < input.before.createdAt ||
            (o.createdAt === input.before.createdAt && o.id < input.before.id),
        )
        .slice(0, 20)
        .map((o) => ({
          _id: o.id,
          pickupAddress: o.pickup.name,
          destinationAddress: o.destination?.name,
          status: o.status,
          createdAt: o.createdAt,
        }))
    case 'feedback':
      s.feedback.unshift(input.content)
      save(s)
      return {}
    case 'deleteAccount':
      reset()
      return { deleted: true }
  }
}
// Demo stand-in for the live offer feed: notices when the set of open demo calls changes.
function watchOffers(changed: () => void) {
  let last = offers(load())
    .map((o) => o.id)
    .join()
  const timer = setInterval(() => {
    const next = offers(load())
      .map((o) => o.id)
      .join()
    if (next !== last) {
      last = next
      changed()
    }
  }, 2000)
  return () => clearInterval(timer)
}
export const local = {
  request: (async (action, input) => execute({ ...input, action } as Command)) as Request,
  watchOffers,
  places,
  role: () => load().role,
  changeRole: (role: Role) => save({ ...load(), role }),
  reset,
  driverLocation: () => load().driver.place,
}

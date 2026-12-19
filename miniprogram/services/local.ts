import { load, save, places, radius, offers, call, act, today, reset } from './demo'
import { active, eligible, distance, Role } from './dispatch'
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
        phone: '139****1234',
        verified: true,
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
    case 'reverse':
      return { address: places[0].name }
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
        meters: distance(o.pickup, d.place),
        createdAt: o.createdAt,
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
        .slice(input.offset, input.offset + 20)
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
  }
}
export const local = {
  request: (async (action, input) => execute({ ...input, action } as Command)) as Request,
  places,
  role: () => load().role,
  changeRole: (role: Role) => save({ ...load(), role }),
  reset,
  driverLocation: () => load().driver.place,
}

import {
  Place,
  Driver,
  Order,
  EventName,
  Role,
  change,
  active,
  newOrder,
  eligible,
  distance,
  dispatchRadius,
} from '../shared/domain/dispatch'
import { photoKinds, type PhotoKind, type Expiry } from '../shared/domain/documents'
import type { Profile } from '../shared/contracts/orders'
export const places: Place[] = [
  { name: '人民广场 · 南门', latitude: 42.9, longitude: 129.5 },
  { name: '市人民医院 · 正门', latitude: 42.904, longitude: 129.491 },
  { name: '中央市场 · 东门', latitude: 42.898, longitude: 129.508 },
  { name: '滨河公园 · 北门', latitude: 42.895, longitude: 129.496 },
  { name: '火车站 · 出站口', latitude: 42.892, longitude: 129.513 },
]
// The demo city dispatches as far as the shared cap allows.
export const radius = dispatchRadius(Number.MAX_SAFE_INTEGER)
// v3: the demo driver starts off duty, so a fresh login lands on the passenger page.
const key = 'jdl-demo-v3'
const passenger = 'demo-rider'
interface DemoState {
  verified: boolean
  application: null | 'pending'
  role: Role
  driver: Driver
  orders: Order[]
  pickup: Place
  destination: Place | null
  feedback: string[]
  // On duty but taking a break.
  paused?: boolean
  // Driver profile extras. Older saved demos lack it and get the defaults below.
  profile?: DemoProfile
  // Trip extras, ratings and complaints added in later versions; older saved demos lack them.
  extras?: Record<string, { amount: number; reason: string; by: 'driver'; at: number }[]>
  notes?: Record<string, string>
  ratings?: {
    id: string
    orderId: string
    stars: number
    tags: string[]
    comment: string
    createdAt: number
  }[]
  tickets?: { id: string; orderId: string; category: string; content: string; createdAt: number }[]
  declined?: number
}
export interface DemoProfile {
  seats: number
  avatar: string
  tags: string[]
  photos: PhotoKind[]
  expiry: Expiry
  pending: Profile['pending']
}
export function demoProfile(s: DemoState): DemoProfile {
  const year = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10)
  return (
    s.profile || {
      seats: 5,
      avatar: '',
      tags: ['熟悉路线'],
      photos: [...photoKinds],
      expiry: { license: year, vehicleLicense: year, permit: year, insurance: year },
      pending: null,
    }
  )
}
function initial(): DemoState {
  return {
    verified: false,
    application: null,
    role: 'passenger',
    driver: {
      id: 'demo-driver',
      name: '王师傅',
      plate: '吉H·12345',
      model: '大众捷达',
      phone: '138****6789',
      place: { latitude: 42.9015, longitude: 129.495, name: '文化路' },
      enabled: true,
      online: false,
      activeId: '',
    },
    orders: [],
    pickup: places[0],
    destination: null,
    feedback: [],
  }
}
export function load(): DemoState {
  const state: DemoState = wx.getStorageSync(key) || initial()
  const o = state.orders[0]
  if (o?.status === 'pending' && Date.now() >= o.expiresAt) {
    state.orders[0] = change(o, 'expire', '', null, Date.now(), radius)
    save(state)
  }
  return state
}
export function save(state: DemoState) {
  wx.setStorageSync(key, state)
}
export function reset() {
  wx.removeStorageSync?.('last-order-local')
  wx.removeStorageSync?.('recent-places-local')
  save(initial())
}
export function call() {
  const state = load()
  if (state.role !== 'passenger' || state.orders.some(active)) throw Error('已有进行中的叫车')
  const now = Date.now()
  const o = newOrder('test-' + now, passenger, state.pickup, state.destination, now, 300)
  state.orders = [o, ...state.orders.slice(0, 99)]
  save(state)
}
export function act(id: string, event: EventName, reason = '') {
  const s = load(),
    o = s.orders[0]
  if (!o || o.id !== id || !active(o)) throw Error('订单已结束')
  const driver = s.role === 'driver' ? s.driver : null
  const next = change(o, event, driver ? driver.id : passenger, driver, Date.now(), radius, reason)
  s.orders[0] = next
  if (driver && next.status === 'accepted') s.driver.activeId = id
  if (!active(next)) s.driver.activeId = ''
  save(s)
}
export function offers(s: DemoState) {
  if (s.paused) return []
  return s.orders
    .filter((o) => o.status === 'pending' && o.expiresAt > Date.now() && eligible(s.driver, o.pickup, radius))
    .sort((a, b) => distance(a.pickup, s.driver.place) - distance(b.pickup, s.driver.place))
}
export function today(s: DemoState) {
  const d = new Date().toDateString()
  return s.orders.filter((o) => o.completedAt && new Date(o.completedAt).toDateString() === d).length
}
export function enabled() {
  return wx.getAccountInfoSync().miniProgram.envVersion === 'develop'
}

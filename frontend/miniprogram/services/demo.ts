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
  fail,
  redispatchReasons,
} from '../shared/domain/dispatch'
import { photoKinds, type PhotoKind, type Expiry } from '../shared/domain/documents'
import type { Application, Profile } from '../shared/contracts/orders'
// Synthetic GCJ-02 points aligned to streets on the preview map, not verified taxi stands.
export const places: Place[] = [
  { name: '民族广场 · 北侧路口', latitude: 42.90765, longitude: 129.49828 },
  { name: '松涛园 · 东侧路口', latitude: 42.90168, longitude: 129.4964 },
  { name: '梨花小学 · 东侧路口', latitude: 42.90252, longitude: 129.50518 },
  { name: '延吉公路客运总站 · 南侧', latitude: 42.89299, longitude: 129.49934 },
  { name: '筑城广场 · 东侧路口', latitude: 42.89255, longitude: 129.48927 },
]
// The demo city dispatches as far as the shared cap allows.
export const radius = dispatchRadius(Number.MAX_SAFE_INTEGER)
// v3: the demo driver starts off duty, so a fresh login lands on the passenger page.
const key = 'jdl-demo-v3'
// The one masked number of the demo account, on the account page and the driver profile alike.
export const demoPhone = '139****1234'
// Saved lists the demo keeps: enough for every screen, bounded in local storage.
export const demoListLimit = 50
const passenger = 'demo-rider'
interface DemoState {
  verified: boolean
  nickname?: string
  application: null | 'pending' | 'rejected'
  // What the demo applicant last submitted, so the form can be filled again.
  applied?: Application
  role: Role
  driver: Driver
  orders: Order[]
  pickup: Place
  destination: Place | null
  feedback: string[]
  // When feedback was sent in the last minute, for the same limit as the server.
  feedbackTimes?: number[]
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
  // Seconds a call waits for a driver. Older saved demos lack it and use the default.
  timeout?: number
  // Calls a driver handed back for another driver, and the drivers each one is no longer offered to.
  redispatched?: Record<string, boolean>
  excluded?: Record<string, string[]>
  // When the passenger put the demo driver on their blacklist; absent when not blocked.
  blockedAt?: number
  // 动态 posts the demo driver wrote; staff posts are fixed text in the simulator.
  posts?: {
    id: string
    content: string
    status: 'pending' | 'published' | 'rejected' | 'withdrawn'
    createdAt: number
  }[]
}
const defaultTimeout = 300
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
      phone: demoPhone,
      place: { ...places[1] },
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
  if (state.role !== 'passenger' || state.orders.some(active)) fail('已有进行中的叫车', 'ACTIVE_ORDER')
  const now = Date.now()
  const o = newOrder('test-' + now, passenger, state.pickup, state.destination, now, timeoutOf(state))
  state.orders = [o, ...state.orders.slice(0, 99)]
  save(prune(state))
}
// Drop per-order extras of orders no longer kept, and cap the saved lists.
export function prune(state: DemoState): DemoState {
  const kept = new Set(state.orders.map((o) => o.id))
  const only = <T>(map: Record<string, T> | undefined) =>
    map && Object.fromEntries(Object.entries(map).filter(([id]) => kept.has(id)))
  return {
    ...state,
    notes: only(state.notes),
    extras: only(state.extras),
    redispatched: only(state.redispatched),
    excluded: only(state.excluded),
    feedback: state.feedback.slice(0, demoListLimit),
    ratings: state.ratings?.slice(0, demoListLimit),
    tickets: state.tickets?.slice(0, demoListLimit),
  }
}
function timeoutOf(s: DemoState) {
  return s.timeout && s.timeout > 0 ? s.timeout : defaultTimeout
}
export function act(
  id: string,
  event: EventName,
  reason = '',
  extras?: NonNullable<DemoState['extras']>[string],
) {
  const s = load(),
    o = s.orders[0]
  if (!o || o.id !== id || !active(o)) fail('订单已结束', 'STATE_CHANGED')
  const role = s.role === 'driver' ? s.driver : null
  // One phone plays both sides, so 已到达 is taken at the pickup instead of checking the distance.
  const driver = role && event === 'arrive' ? { ...role, place: o.pickup } : role
  const now = Date.now()
  let next = change(o, event, driver ? driver.id : passenger, driver, now, radius, reason)
  // A breakdown or a blocked road before boarding hands the call back for another driver.
  if (
    driver &&
    next.status === 'cancelled' &&
    (o.status === 'accepted' || o.status === 'arrived') &&
    redispatchReasons.includes(reason)
  ) {
    next = {
      ...o,
      status: 'pending',
      driverId: '',
      acceptedAt: undefined,
      arrivedAt: undefined,
      expiresAt: now + timeoutOf(s) * 1000,
    }
    s.redispatched = { ...s.redispatched, [id]: true }
    s.excluded = { ...s.excluded, [id]: [...(s.excluded?.[id] || []), driver.id] }
  }
  if (event === 'complete' && extras?.length) s.extras = { ...s.extras, [id]: extras }
  s.orders[0] = next
  if (driver && next.status === 'accepted') s.driver.activeId = id
  if (!active(next) || next.status === 'pending') s.driver.activeId = ''
  save(s)
}
export function offers(s: DemoState) {
  // A blacklisted driver is never offered this passenger's calls.
  if (s.paused || s.blockedAt) return []
  return s.orders
    .filter(
      (o) =>
        o.status === 'pending' &&
        o.expiresAt > Date.now() &&
        !s.excluded?.[o.id]?.includes(s.driver.id) &&
        eligible(s.driver, o.pickup, radius),
    )
    .sort((a, b) => distance(a.pickup, s.driver.place) - distance(b.pickup, s.driver.place))
}
export function today(s: DemoState) {
  const d = new Date().toDateString()
  return s.orders.filter((o) => o.completedAt && new Date(o.completedAt).toDateString() === d).length
}
// Preview and trial versions may show the demo; a published version never does. Builds made by
// scripts/release.cjs set a cloud environment, which turns the demo off in every version.
export function enabled() {
  return wx.getAccountInfoSync().miniProgram.envVersion !== 'release'
}

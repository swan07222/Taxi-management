// Service areas and recorded routes. Coordinates are GCJ-02 degrees, as everywhere else.
// Self-contained so the staff service can use it without the order rules.
import type { DispatchMode } from './dispatch'
import type { TripMeasure } from './fare'
export type { DispatchMode }
type Point = { latitude: number; longitude: number }
// Same 6371 km sphere as dispatch.ts.
function distance(a: Point, b: Point) {
  const r = Math.PI / 180
  const h =
    Math.sin(((a.latitude - b.latitude) * r) / 2) ** 2 +
    Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((a.longitude - b.longitude) * r) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}
// [longitude, latitude] pairs, matching the PostgreSQL point order.
export type Ring = [number, number][]
export type AreaKind = 'city' | 'key' | 'blocked'
export interface Area {
  _id: string
  name: string
  kind: AreaKind
  polygon: Ring
  enabled: boolean
  // Optional per-area dispatch and fare rules; missing fields use the global settings.
  dispatch?: Partial<DispatchRules> | null
  fare?: Record<string, number> | null
}
export interface DispatchRules {
  mode: DispatchMode
  // How long an assigned driver has to answer before the call passes to the next driver.
  assignSeconds: number
  // Relative weights of the ranking terms. They need not add up to one.
  weights: { distance: number; score: number; idle: number }
}
export const defaultDispatch: DispatchRules = {
  mode: 'grab',
  assignSeconds: 20,
  weights: { distance: 0.6, score: 0.3, idle: 0.1 },
}

export function validRing(ring: unknown): ring is Ring {
  return (
    Array.isArray(ring) &&
    ring.length >= 3 &&
    ring.length <= 200 &&
    ring.every(
      (p) =>
        Array.isArray(p) &&
        p.length === 2 &&
        Number.isFinite(p[0]) &&
        Math.abs(p[0]) <= 180 &&
        Number.isFinite(p[1]) &&
        Math.abs(p[1]) <= 90,
    )
  )
}
// Ray casting. Points on an edge may fall either way; areas are drawn with margin.
export function inside(p: Point, ring: Ring) {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p.latitude !== yj > p.latitude) {
      const x = ((xj - xi) * (p.latitude - yi)) / (yj - yi) + xi
      if (p.longitude < x) hit = !hit
    }
  }
  return hit
}
// Where a pickup belongs. A blocked zone wins over everything. When any city boundary is
// configured, points outside all of them are out of service. A key area inside a city is returned
// as `zone`: the call still belongs to the city, whose drivers and staff serve it.
export function locate(p: Point, areas: Area[]) {
  const live = areas.filter((a) => a.enabled && validRing(a.polygon))
  const blocked = live.find((a) => a.kind === 'blocked' && inside(p, a.polygon))
  if (blocked) return { allowed: false, area: blocked, zone: null, reason: blocked.name + '暂不提供服务' }
  const key = live.find((a) => a.kind === 'key' && inside(p, a.polygon))
  const cities = live.filter((a) => a.kind === 'city')
  const city = cities.find((a) => inside(p, a.polygon))
  if (cities.length && !city)
    return { allowed: false, area: null, zone: null, reason: '该地点不在服务范围内' }
  return { allowed: true, area: city || key || null, zone: (city && key) || null, reason: '' }
}
export function dispatchRulesInput(input: unknown): DispatchRules | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const w = (r.weights || {}) as Record<string, unknown>
  const weight = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10
  if (r.mode !== 'grab' && r.mode !== 'assign') return null
  if (!Number.isSafeInteger(r.assignSeconds) || (r.assignSeconds as number) < 5) return null
  if ((r.assignSeconds as number) > 300) return null
  if (!weight(w.distance) || !weight(w.score) || !weight(w.idle)) return null
  if ((w.distance as number) + (w.score as number) + (w.idle as number) <= 0) return null
  return {
    mode: r.mode,
    assignSeconds: r.assignSeconds as number,
    weights: { distance: w.distance as number, score: w.score as number, idle: w.idle as number },
  }
}
export function mergeRules(base: DispatchRules, override?: Partial<DispatchRules> | null): DispatchRules {
  if (!override) return base
  return {
    mode: override.mode || base.mode,
    assignSeconds: override.assignSeconds || base.assignSeconds,
    weights: { ...base.weights, ...(override.weights || {}) },
  }
}
export interface Candidate {
  id: string
  meters: number
  score: number
  // Minutes since the driver last finished or went on duty; a long-idle car drives empty.
  idleMinutes: number
}
// Highest first. Distance is scaled to the dispatch radius, score to 100 and idle time to an hour.
export function rank(list: Candidate[], rules: DispatchRules, radius: number) {
  const { distance: wd, score: ws, idle: wi } = rules.weights
  const value = (c: Candidate) =>
    wd * (1 - Math.min(1, c.meters / Math.max(1, radius))) +
    ws * (Math.max(0, Math.min(100, c.score)) / 100) +
    wi * Math.min(1, Math.max(0, c.idleMinutes) / 60)
  return [...list].sort((a, b) => value(b) - value(a) || a.meters - b.meters || (a.id < b.id ? -1 : 1))
}
// A recorded route: [longitude, latitude, unix ms]. Bounded to keep one order row small, so long
// trips are thinned: bill from the order's running distance, not from trackMeters of the route.
export type Track = [number, number, number][]
export const trackLimit = 2000
// Unrounded metres between two route points, for a running total that must not drift.
export function legMeters(a: Track[number], b: Track[number]) {
  return distance({ longitude: a[0], latitude: a[1] }, { longitude: b[0], latitude: b[1] })
}
export function trackMeters(track: Track) {
  let total = 0
  for (let i = 1; i < track.length; i++) total += legMeters(track[i - 1], track[i])
  return Math.round(total)
}
// Fastest plausible taxi speed, in metres per second (150 km/h). Location reports are driver
// input: a point that implies more than this from the previous one is GPS noise or spoofing.
export const maxSpeed = 150 / 3.6
// Older bookings have only the stored track. Newer ones keep the distance before thinning.
export function driven(order: { tripMeters?: number; route?: Track }) {
  const meters = order.tripMeters
  if (typeof meters === 'number' && Number.isFinite(meters)) return meters
  return trackMeters(Array.isArray(order.route) ? order.route : [])
}
// Staff stop the clock at the last report. A driver stops it at drop-off.
export function tripMeasure(meters: number, startedAt: number, end: number, arrivedAt?: number): TripMeasure {
  const seconds = Math.max(0, (end - startedAt) / 1000)
  return {
    meters: Math.round(Math.min(meters, seconds * maxSpeed)),
    seconds,
    waitSeconds: arrivedAt ? Math.max(0, (startedAt - arrivedAt) / 1000) : 0,
    startedAt,
  }
}
// GPS jitter allowed on top of maxSpeed, so two quick reports a few metres apart still count.
export const jumpSlackMeters = 100
function withinSpeed(moved: number, elapsed: number) {
  return moved <= (Math.max(0, elapsed) / 1000) * maxSpeed + jumpSlackMeters
}
export function plausible(from: [number, number, number], p: Point, at: number) {
  const moved = distance({ longitude: from[0], latitude: from[1] }, p)
  return withinSpeed(moved, at - from[2])
}
// Add a point when the car has moved enough to matter; thin the middle when the route is full.
// An implausible jump is dropped: the route, and the running distance built from it, stay put.
// So is a report stamped before the last point: two reports racing for the order lock can commit
// out of order, and an older point would make the route run backwards in time.
export function extend(track: Track, p: Point, at: number, minMeters = 25): Track {
  return appendLeg(track, p, at, minMeters)?.route ?? track
}
export function appendLeg(track: Track, p: Point, at: number, minMeters = 25) {
  const last = track[track.length - 1]
  if (last && at < last[2]) return null
  const point: Track[number] = [p.longitude, p.latitude, at]
  const meters = last ? legMeters(last, point) : 0
  if (last && (meters < minMeters || !withinSpeed(meters, at - last[2]))) return null
  let next: Track = [...track, point]
  if (next.length > trackLimit) next = next.filter((_, i) => i === 0 || i === next.length - 1 || i % 2 === 1)
  return { route: next, meters }
}
// Risk thresholds shared by the server checks and the staff console text.
export const risk = {
  // Stationary this long during a trip.
  longStopMinutes: 8,
  // Driven distance above this multiple of the estimate, and at least this many extra metres.
  detourFactor: 1.6,
  detourMinMeters: 2000,
  // Continuous time on duty before a rest reminder.
  fatigueMinutes: 240,
  // Cancellations a driver may make in one China business day before staff are alerted.
  driverCancelsPerDay: 3,
  // No report at all for this long ends a shift, so the next report starts a new one.
  shiftGapMinutes: 20,
  // No location from the driver this long during a trip: staff are alerted and may close it.
  silentMinutes: 5,
  // Staff may close a trip early once the driver has been silent this long.
  closeSilentMinutes: 10,
}
export function stoppedSince(track: Track, now: number, radius = 50) {
  const last = track[track.length - 1]
  if (!last) return 0
  // The track only grows on movement, so the last point's time is when the car stopped.
  return radius > 0 ? Math.max(0, now - last[2]) : 0
}

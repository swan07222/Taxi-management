// Fares in fen (1/100 yuan) so totals never pick up floating point error.
// Distances are metres and durations seconds. The server computes every fare;
// clients only show the same function's result for a live estimate.
export interface FareRule {
  // 起步价 covers the first baseMeters.
  base: number
  baseMeters: number
  // 里程费 per kilometre beyond the base distance.
  perKm: number
  // 时长费 per minute of the trip.
  perMinute: number
  // 等候费 per minute after the free minutes, counted from 已到达 to 乘客已上车.
  freeWaitMinutes: number
  waitPerMinute: number
  // 夜间附加费: a percentage of the metered amount for trips that start between these hours (China time).
  nightStartHour: number
  nightEndHour: number
  nightPercent: number
}
export type FareKind = 'base' | 'distance' | 'duration' | 'waiting' | 'night' | 'extra' | 'adjust'
export interface FareLine {
  kind: FareKind
  label: string
  amount: number
}
export interface Adjustment {
  amount: number
  reason: string
  by: 'driver' | 'admin'
  at: number
}
export interface Fare {
  lines: FareLine[]
  total: number
  meters: number
  seconds: number
  waitSeconds: number
}
export interface TripMeasure {
  meters: number
  seconds: number
  waitSeconds: number
  startedAt: number
}
export const defaultFareRule: FareRule = {
  base: 800,
  baseMeters: 3000,
  perKm: 200,
  perMinute: 30,
  freeWaitMinutes: 3,
  waitPerMinute: 50,
  nightStartHour: 23,
  nightEndHour: 5,
  nightPercent: 20,
}
// 附加费 a driver may add at the end of a trip, with a reason. Staff can add any reason.
export const extraReasons = ['过路费', '停车费', '过桥费', '行李费']
// The passenger has not confirmed driver extras, so one trip's extras together stay small.
export const maxExtraTotal = 10000
export const maxExtra = maxExtraTotal
export function driverExtras(adjustments: Adjustment[]) {
  return adjustments.reduce((sum, a) => sum + (a.by === 'driver' ? a.amount : 0), 0)
}
export const fareLabels: Record<FareKind, string> = {
  base: '起步价',
  distance: '里程费',
  duration: '时长费',
  waiting: '等候费',
  night: '夜间附加费',
  extra: '附加费',
  adjust: '费用调整',
}
const int = (v: unknown, lo: number, hi: number) =>
  Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi
// Staff input. Every amount is a whole number of fen; hours are 0 to 23.
export function fareRuleInput(input: unknown): FareRule | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const ok =
    int(r.base, 0, 100000) &&
    int(r.baseMeters, 0, 100000) &&
    int(r.perKm, 0, 10000) &&
    int(r.perMinute, 0, 10000) &&
    int(r.freeWaitMinutes, 0, 120) &&
    int(r.waitPerMinute, 0, 10000) &&
    int(r.nightStartHour, 0, 23) &&
    int(r.nightEndHour, 0, 23) &&
    int(r.nightPercent, 0, 200)
  if (!ok) return null
  const keys = Object.keys(defaultFareRule) as (keyof FareRule)[]
  return Object.fromEntries(keys.map((k) => [k, r[k] as number])) as unknown as FareRule
}
function chinaHour(t: number) {
  return new Date(t + 28800000).getUTCHours()
}
export function isNight(rule: FareRule, t: number) {
  const h = chinaHour(t)
  const { nightStartHour: s, nightEndHour: e } = rule
  if (s === e) return false
  return s < e ? h >= s && h < e : h >= s || h < e
}
const round = (fen: number) => Math.max(0, Math.round(fen))
export function computeFare(rule: FareRule, trip: TripMeasure, adjustments: Adjustment[] = []): Fare {
  const meters = Math.max(0, Math.round(trip.meters))
  const seconds = Math.max(0, Math.round(trip.seconds))
  const waitSeconds = Math.max(0, Math.round(trip.waitSeconds))
  const lines: FareLine[] = [{ kind: 'base', label: fareLabels.base, amount: rule.base }]
  const extraKm = Math.max(0, meters - rule.baseMeters) / 1000
  const distanceFee = round(extraKm * rule.perKm)
  if (distanceFee) lines.push({ kind: 'distance', label: fareLabels.distance, amount: distanceFee })
  const durationFee = round((seconds / 60) * rule.perMinute)
  if (durationFee) lines.push({ kind: 'duration', label: fareLabels.duration, amount: durationFee })
  const chargedWait = Math.max(0, Math.ceil(waitSeconds / 60) - rule.freeWaitMinutes)
  const waitFee = round(chargedWait * rule.waitPerMinute)
  if (waitFee) lines.push({ kind: 'waiting', label: fareLabels.waiting, amount: waitFee })
  const metered = lines.reduce((sum, l) => sum + l.amount, 0)
  if (trip.startedAt && isNight(rule, trip.startedAt) && rule.nightPercent) {
    const night = round((metered * rule.nightPercent) / 100)
    if (night) lines.push({ kind: 'night', label: fareLabels.night, amount: night })
  }
  for (const a of adjustments)
    lines.push({
      kind: a.by === 'driver' ? 'extra' : 'adjust',
      label: (a.by === 'driver' ? fareLabels.extra : fareLabels.adjust) + '（' + a.reason + '）',
      amount: a.amount,
    })
  // A staff reduction can exceed the fare. The charge stops at zero, and an explicit line keeps the
  // lines summing to the total.
  const raw = lines.reduce((sum, l) => sum + l.amount, 0)
  if (raw < 0) lines.push({ kind: 'adjust', label: fareLabels.adjust + '（不低于零）', amount: -raw })
  const total = Math.max(0, raw)
  return { lines, total, meters, seconds, waitSeconds }
}
// Before the trip, estimate road distance from the straight line and an average city speed.
export const roadFactor = 1.3
export const citySpeed = 25 / 3.6
export function estimate(rule: FareRule, straightMeters: number, startedAt: number) {
  const meters = Math.round(straightMeters * roadFactor)
  const seconds = Math.round(meters / citySpeed)
  return computeFare(rule, { meters, seconds, waitSeconds: 0, startedAt })
}
export function yuan(fen: number) {
  const sign = fen < 0 ? '-' : ''
  const v = Math.abs(Math.round(fen))
  return sign + Math.floor(v / 100) + '.' + ('0' + (v % 100)).slice(-2)
}
export function adjustmentInput(
  input: unknown,
  by: Adjustment['by'],
  now: number,
  allowed: string[] = extraReasons,
): Adjustment | null {
  if (!input || typeof input !== 'object') return null
  const { amount, reason } = input as Record<string, unknown>
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 40) return null
  if (by === 'driver' && (!allowed.includes(reason) || !int(amount, 1, maxExtra))) return null
  if (by === 'admin' && !int(amount, -100000, 100000)) return null
  return { amount: amount as number, reason: reason.trim(), by, at: now }
}

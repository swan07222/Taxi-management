// Service quality: driver statistics, the service score, ratings, complaints and cancellation fault.
export const passengerDefaults = { orders: 0, completed: 0, cancelled: 0, complaints: 0 }
export const freeCancelWindow = 2 * 60000
export const contactWindow = 24 * 3600000

export interface DriverStats {
  // Offers shown by assignment, accepted, declined with a reason, and left unanswered.
  assigned: number
  accepted: number
  declined: number
  missed: number
  completed: number
  // Cancellations the driver was responsible for, as China-day timestamps for the rolling window.
  cancels: number[]
  // Every cancellation by the driver, whoever was at fault. Feeds the daily frequent-cancel alert.
  driverCancels: number[]
  // Today's cancellations given as 乘客要求取消, which nothing verifies.
  passengerAsked: number[]
  ratingSum: number
  ratingCount: number
  // Points removed by upheld complaints, net of successful appeals.
  deductions: number
}
const times = (x: unknown) => (Array.isArray(x) ? x.filter((t) => Number.isFinite(t)).slice(-100) : [])
export function stats(value: unknown): DriverStats {
  const v = value && typeof value === 'object' ? (value as Partial<DriverStats>) : {}
  const n = (x: unknown) => (Number.isFinite(x) && (x as number) >= 0 ? (x as number) : 0)
  return {
    assigned: n(v.assigned),
    accepted: n(v.accepted),
    declined: n(v.declined),
    missed: n(v.missed),
    completed: n(v.completed),
    cancels: times(v.cancels),
    driverCancels: times(v.driverCancels),
    passengerAsked: times(v.passengerAsked),
    ratingSum: n(v.ratingSum),
    ratingCount: n(v.ratingCount),
    deductions: n(v.deductions),
  }
}
const monthMs = 30 * 86400000
export function recentCancels(s: DriverStats, now: number) {
  return s.cancels.filter((t) => t > now - monthMs).length
}
// Share of calls the driver answered, of those offered by assignment or declined from the hall.
export function acceptanceRate(s: DriverStats) {
  const offered = s.accepted + s.declined + s.missed
  return offered ? s.accepted / offered : 1
}
// Share of accepted calls that reached the end of the trip.
export function completionRate(s: DriverStats) {
  return s.accepted ? Math.min(1, s.completed / s.accepted) : 1
}
export function averageRating(s: DriverStats) {
  return s.ratingCount ? s.ratingSum / s.ratingCount : 0
}
// 服务分 out of 100. New drivers start at 100. Ratings below five stars, cancellations in the last
// 30 days, a low acceptance rate and upheld complaints lower it.
export function serviceScore(s: DriverStats, now: number) {
  let score = 100
  if (s.ratingCount) score -= (5 - averageRating(s)) * 10
  score -= recentCancels(s, now) * 2
  const offered = s.accepted + s.declined + s.missed
  if (offered >= 10) score -= Math.max(0, 0.8 - acceptanceRate(s)) * 50
  score -= s.deductions
  return Math.max(0, Math.min(100, Math.round(score)))
}
// The saved score is only refreshed when a counter changes, but cancellations age out by themselves.
export function currentScore(driver: { stats?: unknown; score?: number }, now: number) {
  if (driver.stats) return serviceScore(stats(driver.stats), now)
  return Number.isFinite(driver.score) ? (driver.score as number) : 100
}
export const scoreRules = [
  '新司机从 100 分开始',
  '评分每低于 5 星 1 星，扣 10 分（按平均分）',
  '近 30 天每次本人责任取消扣 2 分',
  '接单率低于 80% 时按差额扣分（满 10 次后计算）',
  '投诉经核实后按处理结果扣分，申诉成功后退回',
]
export const ratingTags = [
  '准时到达',
  '车内整洁',
  '驾驶平稳',
  '服务热情',
  '路线熟悉',
  '态度不好',
  '车内有异味',
  '驾驶不稳',
]
// Offered only with a low rating. Tags staff add in the console are offered with any rating.
export const lowRatingTags = ['态度不好', '车内有异味', '驾驶不稳']
export const lowRating = 3
export function tagsFor(stars: number, tags: string[]) {
  if (stars < 1) return []
  if (stars > lowRating) return tags.filter((t) => !lowRatingTags.includes(t))
  return [...tags].sort((a, b) => Number(lowRatingTags.includes(b)) - Number(lowRatingTags.includes(a)))
}
export const complaintCategories = [
  '服务态度',
  '迟到或未到达',
  '绕路',
  '乱收费',
  '车辆不符',
  '危险驾驶',
  '其他',
]
export const declineReasons = ['距离太远', '方向不顺', '即将收车', '车况不便', '其他']
// A rating carries at most this many tags; the rating form stops adding more at this count.
export const maxRatingTags = 4
export function ratingInput(input: unknown, allowed: string[] = ratingTags) {
  if (!input || typeof input !== 'object') return null
  const { stars, tags = [], comment = '' } = input as Record<string, unknown>
  if (!Number.isInteger(stars) || (stars as number) < 1 || (stars as number) > 5) return null
  if (
    !Array.isArray(tags) ||
    tags.length > maxRatingTags ||
    !tags.every((t) => allowed.includes(t as string))
  )
    return null
  if (typeof comment !== 'string' || comment.length > 200) return null
  return { stars: stars as number, tags: [...new Set(tags as string[])], comment: comment.trim() }
}
export type Fault = 'driver' | 'passenger' | 'platform' | 'none'
export const faultLabels: Record<Fault, string> = {
  driver: '司机责任',
  passenger: '乘客责任',
  platform: '平台责任',
  none: '无责',
}
export interface Contact {
  by?: string
  at?: number
}
// Default responsibility for a cancellation. Staff can change it.
// A driver's word alone never blames the passenger. 无法联系乘客 is the passenger's fault only after
// the driver arrived, waited the free waiting time and tried to call through the app; otherwise it
// is the driver's. 乘客要求取消 cannot be verified, so it blames nobody (it still counts toward the
// driver's daily cancellation alert).
export function cancelFault(
  order: {
    cancelBy?: string
    reason?: string
    acceptedAt?: number
    arrivedAt?: number
    cancelledAt?: number
    contacts?: unknown
    // Set by the server when the passenger gave 司机迟迟未到 and the driver did not get closer.
    driverStalled?: boolean
  },
  freeWaitMinutes = 3,
): Fault {
  if (order.cancelBy === 'admin') return 'platform'
  if (order.cancelBy === 'passenger') {
    if (!order.acceptedAt) return 'none'
    if (!order.arrivedAt && order.reason === '司机迟迟未到' && order.driverStalled === true) return 'none'
    // A free change of mind within two minutes of acceptance.
    if (!order.arrivedAt && (order.cancelledAt || 0) - order.acceptedAt <= freeCancelWindow) return 'none'
    return 'passenger'
  }
  if (order.cancelBy === 'driver') {
    if (order.reason === '无法联系乘客') return unreachable(order, freeWaitMinutes) ? 'passenger' : 'driver'
    if (order.reason === '乘客要求取消' || order.reason === '道路无法通行') return 'none'
    return 'driver'
  }
  return 'none'
}
function unreachable(
  order: { arrivedAt?: number; cancelledAt?: number; contacts?: unknown },
  freeWaitMinutes: number,
) {
  const arrived = order.arrivedAt
  if (!arrived || !Number.isFinite(arrived)) return false
  const wait = Math.max(0, Number.isFinite(freeWaitMinutes) ? freeWaitMinutes : 3) * 60000
  if ((order.cancelledAt || 0) - arrived < wait) return false
  const contacts = Array.isArray(order.contacts) ? (order.contacts as Contact[]) : []
  return contacts.some((c) => c && c.by === 'driver' && Number.isFinite(c.at) && (c.at as number) >= arrived)
}
export type TicketKind = 'complaint' | 'appeal' | 'dispute' | 'fare' | 'feedback'
export type TicketStatus = 'open' | 'assigned' | 'resolved' | 'closed'
export const ticketKinds: Record<TicketKind, string> = {
  complaint: '投诉',
  appeal: '申诉',
  dispute: '纠纷',
  fare: '费用异议',
  feedback: '意见反馈',
}
export const ticketStatuses: Record<TicketStatus, string> = {
  open: '待分派',
  assigned: '处理中',
  resolved: '已处理',
  closed: '已关闭',
}
// Passengers flagged for repeated complaints against them.
export const complaintFlag = 3

// Service quality: driver statistics, the service score, ratings, complaints and cancellation fault.
export interface DriverStats {
  // Offers shown by assignment, accepted, declined with a reason, and left unanswered.
  assigned: number
  accepted: number
  declined: number
  missed: number
  completed: number
  // Cancellations the driver was responsible for, as China-day timestamps for the rolling window.
  cancels: number[]
  ratingSum: number
  ratingCount: number
  // Points removed by upheld complaints, net of successful appeals.
  deductions: number
}
export const emptyStats: DriverStats = {
  assigned: 0,
  accepted: 0,
  declined: 0,
  missed: 0,
  completed: 0,
  cancels: [],
  ratingSum: 0,
  ratingCount: 0,
  deductions: 0,
}
export function stats(value: unknown): DriverStats {
  const v = value && typeof value === 'object' ? (value as Partial<DriverStats>) : {}
  const n = (x: unknown) => (Number.isFinite(x) && (x as number) >= 0 ? (x as number) : 0)
  return {
    assigned: n(v.assigned),
    accepted: n(v.accepted),
    declined: n(v.declined),
    missed: n(v.missed),
    completed: n(v.completed),
    cancels: Array.isArray(v.cancels) ? v.cancels.filter((t) => Number.isFinite(t)).slice(-100) : [],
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
export function ratingInput(input: unknown) {
  if (!input || typeof input !== 'object') return null
  const { stars, tags = [], comment = '' } = input as Record<string, unknown>
  if (!Number.isInteger(stars) || (stars as number) < 1 || (stars as number) > 5) return null
  if (!Array.isArray(tags) || tags.length > 4 || !tags.every((t) => ratingTags.includes(t as string)))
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
// Default responsibility for a cancellation. Staff can change it.
export function cancelFault(order: {
  cancelBy?: string
  reason?: string
  acceptedAt?: number
  arrivedAt?: number
  cancelledAt?: number
}): Fault {
  if (order.cancelBy === 'admin') return 'platform'
  if (order.cancelBy === 'passenger') {
    if (!order.acceptedAt) return 'none'
    // A free change of mind within two minutes of acceptance.
    if (!order.arrivedAt && (order.cancelledAt || 0) - order.acceptedAt <= 120000) return 'none'
    return 'passenger'
  }
  if (order.cancelBy === 'driver') {
    if (order.reason === '无法联系乘客' || order.reason === '乘客要求取消') return 'passenger'
    if (order.reason === '道路无法通行') return 'none'
    return 'driver'
  }
  return 'none'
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

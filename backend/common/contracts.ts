import type { Operations } from '../../shared/contracts/orders'
import type { Status } from '../../shared/domain/dispatch'

// Business days use China Standard Time, independent of the server time zone.
export function dayStart(now: number) {
  return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
}

// 客服电话 until staff save another number under 派单规则.
export const defaultHotline = '0433-282111'
export const leaseMs = 60000
// How far a sent location may be from the last report and still count as the driver's own: the
// tracker reports every ~10 s or 150 m, so at road speed the car is far past it. The cap keeps a
// spoofed position from moving the driver across town.
export function driftMeters(lastSeenAt: number, now: number) {
  return Math.min(1000, Math.max(250, (Math.max(0, now - lastSeenAt) / 1000) * 35))
}
// The driver form can submit one amount for every configured extra reason.
export const maxDictionaryItems = 20
export const reviewAfter = 30 * 60000
// A trip that is still open this long after boarding needs staff to close it.
export const tripReviewAfter = 4 * 3600000
type Pickup = { status: Status; acceptedAt?: number; arrivedAt?: number; boardedAt?: number }
export function overdue(row: Pickup, now: number) {
  if (row.status === 'riding')
    return Number.isFinite(row.boardedAt) && (row.boardedAt as number) <= now - tripReviewAfter
  const since =
    row.status === 'arrived' ? row.arrivedAt : row.status === 'accepted' ? row.acceptedAt : undefined
  return typeof since === 'number' && Number.isFinite(since) && since <= now - reviewAfter
}

// The transport can receive arbitrary JSON. The domain handlers validate values and ownership.
type Command = Record<string, unknown>
const hasId = (v: Command) => typeof v.id === 'string' && v.id.length > 0 && v.id.length <= 100
const hasLocation = (v: Command) => !!v.location && typeof v.location === 'object'
const consent = (v: Command) => v.agreed === true && typeof v.termsVersion === 'string'
const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max
const actions: Record<keyof Operations, (v: Command) => boolean> = {
  login: () => true,
  deleteAccount: () => true,
  acceptTerms: consent,
  sendCode: (v) => consent(v) && typeof v.phone === 'string',
  bindPhone: (v) => consent(v) && typeof v.phone === 'string' && typeof v.code === 'string',
  reserveUpload: (v) => text(v.kind, 30),
  apply: (v) =>
    typeof v.name === 'string' &&
    typeof v.plate === 'string' &&
    typeof v.model === 'string' &&
    (v.areaId === undefined || text(v.areaId, 100)),
  application: () => true,
  profile: () => true,
  updateProfile: (v) => v.avatar !== undefined || v.tags !== undefined,
  requestChange: () => true,
  availability: hasLocation,
  nearby: hasLocation,
  report: hasLocation,
  reverse: hasLocation,
  pause: (v) => typeof v.paused === 'boolean',
  duty: (v) => typeof v.online === 'boolean' && (!v.online || hasLocation(v)),
  create: (v) =>
    typeof v.requestId === 'string' &&
    !!v.pickup &&
    (v.subscribed === undefined || typeof v.subscribed === 'boolean') &&
    (v.subscriptions === undefined ||
      (Array.isArray(v.subscriptions) &&
        v.subscriptions.length <= 3 &&
        v.subscriptions.every((e) => ['accepted', 'arrived', 'closed'].includes(e as string)))) &&
    (v.note === undefined || text(v.note, 60)),
  get: (v) =>
    hasId(v) &&
    (v.routeAfter === undefined || (Number.isSafeInteger(v.routeAfter) && (v.routeAfter as number) >= 0)),
  accept: (v) => hasId(v) && hasLocation(v),
  arrive: (v) => hasId(v) && (v.location === undefined || hasLocation(v)),
  board: hasId,
  complete: (v) =>
    hasId(v) &&
    (v.location === undefined || hasLocation(v)) &&
    (v.extras === undefined || (Array.isArray(v.extras) && v.extras.length <= maxDictionaryItems)),
  cancel: (v) => hasId(v) && (v.reason === undefined || text(v.reason, 40)),
  decline: (v) => hasId(v) && text(v.reason, 40),
  contact: hasId,
  route: (v) => !!v.from && typeof v.from === 'object' && !!v.to && typeof v.to === 'object',
  rate: (v) => hasId(v) && Number.isInteger(v.stars),
  complain: (v) => hasId(v) && text(v.category, 20) && text(v.content, 500),
  tickets: () => true,
  appeal: (v) => text(v.ticketId, 100) && (v.ticketId as string).length > 0 && text(v.content, 500),
  ratings: (v) =>
    v.before === undefined ||
    Number.isSafeInteger(v.before) ||
    (!!v.before && typeof v.before === 'object' && Number.isSafeInteger((v.before as Command).createdAt)),
  driverStats: () => true,
  feed: (v) => v.before === undefined || (!!v.before && typeof v.before === 'object'),
  myPosts: () => true,
  postFeed: (v) => typeof v.content === 'string' && v.content.trim().length > 0 && v.content.length <= 500,
  withdrawPost: hasId,
  blocklist: () => true,
  blockDriver: hasId,
  unblockDriver: (v) => typeof v.driverId === 'string' && v.driverId.length > 0 && v.driverId.length <= 100,
  share: hasId,
  shared: (v) => typeof v.token === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v.token),
  sos: (v) =>
    (v.id === undefined || hasId(v)) &&
    (v.incidentId === undefined ||
      (typeof v.incidentId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(v.incidentId))) &&
    (v.freshFix === undefined || (typeof v.freshFix === 'boolean' && !!v.incidentId)),
  nickname: (v) => text(v.nickname, 20),
  spots: hasLocation,
  help: () => true,
  history: (v) =>
    (v.driver === undefined || typeof v.driver === 'boolean') &&
    (v.before === undefined || (!!v.before && typeof v.before === 'object')),
  driverAlert: () => true,
  feedback: (v) => typeof v.content === 'string',
}
export function knownAction(action: unknown): action is keyof Operations {
  return typeof action === 'string' && Object.hasOwn(actions, action)
}
export function validCommand(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const v = input as Command
  return knownAction(v.action) && actions[v.action](v)
}

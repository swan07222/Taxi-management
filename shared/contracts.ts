import type { Operations } from '../miniprogram/services/contract'
import type { Status } from '../miniprogram/services/dispatch'

// Business days use China Standard Time, independent of the server time zone.
export function dayStart(now: number) {
  return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
}

export const leaseMs = 60000
export const reviewAfter = 30 * 60000
type Pickup = { status: Status; acceptedAt?: number; arrivedAt?: number }
export function overdue(row: Pickup, now: number) {
  const since =
    row.status === 'arrived' ? row.arrivedAt : row.status === 'accepted' ? row.acceptedAt : undefined
  return typeof since === 'number' && Number.isFinite(since) && since <= now - reviewAfter
}
export function vehicle(name: unknown, plate: unknown, model: unknown) {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const fields = {
    name: text(name),
    plate: text(plate).toUpperCase().replace(/\s/g, ''),
    vehicleModel: text(model),
  }
  if (fields.name.length < 2 || fields.name.length > 30) return { error: '请填写真实姓名' }
  if (!/^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/.test(fields.plate))
    return { error: '请填写正确的车牌号，如 吉H12345' }
  if (fields.vehicleModel.length < 2 || fields.vehicleModel.length > 50)
    return { error: '请填写车型，如 大众捷达' }
  return { fields }
}

// The transport can receive arbitrary JSON. The domain handlers validate values and ownership.
type Command = Record<string, unknown>
const hasId = (v: Command) => typeof v.id === 'string' && v.id.length > 0 && v.id.length <= 100
const hasLocation = (v: Command) => !!v.location && typeof v.location === 'object'
const consent = (v: Command) => v.agreed === true && typeof v.termsVersion === 'string'
const actions: Record<keyof Operations, (v: Command) => boolean> = {
  login: () => true,
  deleteAccount: () => true,
  acceptTerms: consent,
  sendCode: (v) => consent(v) && typeof v.phone === 'string',
  bindPhone: (v) => consent(v) && typeof v.phone === 'string' && typeof v.code === 'string',
  apply: (v) => typeof v.name === 'string' && typeof v.plate === 'string' && typeof v.model === 'string',
  availability: hasLocation,
  nearby: hasLocation,
  report: hasLocation,
  reverse: hasLocation,
  duty: (v) => typeof v.online === 'boolean' && (!v.online || hasLocation(v)),
  create: (v) =>
    typeof v.requestId === 'string' &&
    !!v.pickup &&
    (v.subscribed === undefined || typeof v.subscribed === 'boolean'),
  get: hasId,
  accept: (v) => hasId(v) && hasLocation(v),
  arrive: hasId,
  complete: hasId,
  cancel: hasId,
  history: (v) => v.before === undefined || (!!v.before && typeof v.before === 'object'),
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

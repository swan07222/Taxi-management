import { config } from '../config'
import { simulator } from './runtime'
import { ErrorCode } from '../shared/domain/dispatch'
import type { Request, Operations, SubscriptionEvent } from '../shared/contracts/orders'

export { simulator }
export const configured = !!(simulator || config.environment)

// A failed call. Branch on `code`; `message` is safe to show; `requestId` finds the server log line.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode | 'NETWORK',
    readonly requestId = '',
  ) {
    super(message)
  }
}
const tickets = new WeakMap<object, string>()
let offset = 0
let lastServerTime = 0
export const now = () => Date.now() + offset
async function invoke<K extends keyof Operations>(
  action: K,
  input: Operations[K][0],
): Promise<Operations[K][1]> {
  if (!config.environment) throw new ApiError('平台尚未配置', 'NOT_CONFIGURED')
  let reply
  try {
    reply = await wx.cloud.callFunction({ name: 'orders', data: { ...input, action } })
  } catch {
    throw new ApiError('网络异常，请检查网络后重试', 'NETWORK')
  }
  const result = reply.result as {
    ok: boolean
    code?: ErrorCode
    message?: string
    requestId?: string
    data: Operations[K][1]
    realtime?: string
    serverTime: number
  }
  if (!result?.ok)
    throw new ApiError(
      result?.message || '操作失败，请稍后重试',
      result?.code || 'INTERNAL',
      result?.requestId,
    )
  // A delayed read must never move the clock back to an older response.
  if (Number.isFinite(result.serverTime) && result.serverTime > lastServerTime) {
    lastServerTime = result.serverTime
    offset = result.serverTime - Date.now()
  }
  if (result.realtime && typeof result.data === 'object' && result.data)
    tickets.set(result.data, result.realtime)
  return result.data
}
// A screen cannot show anything until these reads answer, so they must not wait forever. Writes are
// left alone: giving up on one that later succeeds would invite the user to send it twice.
const reads: (keyof Operations)[] = [
  'login',
  'get',
  'history',
  'nearby',
  'availability',
  'reverse',
  'spots',
  'route',
  'tickets',
  'ratings',
  'profile',
  'application',
  'shared',
  'driverStats',
  'blocklist',
  'feed',
  'myPosts',
  'help',
]
export function deadline<T>(reply: Promise<T>, ms = 15000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ApiError('连接超时，请重试', 'NETWORK')), ms)
    reply.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
const send: Request = simulator?.request || invoke
export const request: Request = (action, input) =>
  reads.includes(action) ? deadline(send(action, input)) : send(action, input)

export function codeOf(e: unknown): string {
  return e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : ''
}
export function message(e: unknown) {
  if (e instanceof ApiError) return e.message
  return e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '连接失败，请稍后重试'
}
export function toast(title: string) {
  wx.showToast({ title, icon: 'none' })
}
// Asks for one subscription template. Resolves whether the user accepted it.
export function subscribe(id: string) {
  // 设置 · 订单消息提醒 turned off: never ask.
  if (simulator || !id || wx.getStorageSync('notify-off') === true) return Promise.resolve(false)
  return new Promise<boolean>((resolve) =>
    wx.requestSubscribeMessage({
      tmplIds: [id],
      success: (res) => resolve(res[id] === 'accept'),
      fail: () => resolve(false),
    }),
  )
}
const events: SubscriptionEvent[] = ['accepted', 'arrived', 'closed']
// The passenger's trip templates, asked for together in one prompt (WeChat allows three at most).
// Release builds made before `templates` existed only carry templateId, which stands for `accepted`.
export function tripTemplates(): Partial<Record<SubscriptionEvent, string>> {
  const set = ((config as Record<string, unknown>).templates || {}) as Partial<
    Record<SubscriptionEvent, string>
  >
  const ids: Partial<Record<SubscriptionEvent, string>> = {}
  for (const event of events) {
    const id = (set[event] || (event === 'accepted' ? config.templateId : '')).trim()
    if (id && !Object.values(ids).includes(id)) ids[event] = id
  }
  return ids
}
// Returns the trip events the passenger accepted messages for.
export function subscribeTrip(): Promise<SubscriptionEvent[]> {
  const ids = tripTemplates()
  const tmplIds = Object.values(ids).slice(0, 3) as string[]
  if (simulator || !tmplIds.length || wx.getStorageSync('notify-off') === true) return Promise.resolve([])
  return new Promise<SubscriptionEvent[]>((resolve) =>
    wx.requestSubscribeMessage({
      tmplIds,
      success: (res) =>
        resolve(
          events.filter((event) => ids[event] && (res as Record<string, string>)[ids[event]] === 'accept'),
        ),
      fail: () => resolve([]),
    }),
  )
}
type Stop = () => void
// Tickets belong to the exact authorized read. A late response cannot replace a newer feed.
function listen(data: object, changed: Stop, failed: Stop): Stop | null {
  const ticket = tickets.get(data)
  if (!config.realtimeUrl || !ticket) return null
  tickets.delete(data)
  const socket = wx.connectSocket({
    url: config.realtimeUrl,
    header: { Authorization: 'Bearer ' + ticket },
    success: () => {},
    fail: failed,
  })
  let closed = false
  const timeout = setTimeout(failed, 8000)
  const stop = () => {
    clearTimeout(timeout)
    if (!closed) socket.close({ fail: () => {} })
    closed = true
  }
  socket.onOpen(() => {
    clearTimeout(timeout)
    if (closed) socket.close({ fail: () => {} })
    else changed() // Reconcile any commits between the read and the handshake.
  })
  socket.onMessage(({ data }) => {
    if (data === 'change') changed()
  })
  socket.onError(failed)
  socket.onClose(() => {
    if (!closed) {
      closed = true
      failed()
    }
  })
  return stop
}
export function watchOrder(order: object, changed: Stop, failed: Stop) {
  return simulator ? null : listen(order, changed, failed)
}
export function watchOffers(offers: object, changed: Stop, failed: Stop) {
  return simulator ? simulator.watchOffers(changed) : listen(offers, changed, failed)
}

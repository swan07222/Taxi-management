import { config } from '../config'
import { simulator } from './runtime'
import { cellsAround, ErrorCode } from './dispatch'
import type { Request, Operations } from './contract'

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
let offset = 0
export const now = () => Date.now() + offset
async function invoke<K extends keyof Operations>(
  action: K,
  input: Operations[K][0],
): Promise<Operations[K][1]> {
  if (!config.environment) throw new ApiError('平台尚未配置', 'NOT_CONFIGURED')
  let reply
  try {
    reply = await wx.cloud.callFunction({ name: 'orders', data: { action, ...input } })
  } catch {
    throw new ApiError('网络异常，请检查网络后重试', 'NETWORK')
  }
  const result = reply.result as {
    ok: boolean
    code?: ErrorCode
    message?: string
    requestId?: string
    data: Operations[K][1]
    serverTime: number
  }
  if (!result?.ok)
    throw new ApiError(result?.message || '操作失败，请稍后重试', result?.code || 'INTERNAL', result?.requestId)
  offset = result.serverTime - Date.now()
  return result.data
}
export const request: Request = simulator?.request || invoke

export function codeOf(e: unknown): string {
  return e instanceof ApiError ? e.code : (e as { code?: string })?.code || ''
}
export function message(e: unknown) {
  if (e instanceof ApiError) return e.message
  return e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '连接失败，请稍后重试'
}
export function toast(title: string) {
  wx.showToast({ title, icon: 'none' })
}
export function subscribe() {
  const id = config.templateId
  if (simulator || !id) return Promise.resolve(false)
  return new Promise<boolean>((resolve) =>
    wx.requestSubscribeMessage({
      tmplIds: [id],
      success: (res) => resolve(res[id] === 'accept'),
      fail: () => resolve(false),
    }),
  )
}
type Stop = () => void
// Passenger: wake when their own pending order changes. Returns null when live push is off.
export function watchOrder(uid: string, id: string, changed: () => void, failed: () => void): Stop | null {
  if (simulator || !config.watch) return null
  try {
    const watcher = wx.cloud
      .database()
      .collection('orders')
      .where({ _id: id, passengerOpenid: uid })
      .watch({ onChange: changed, onError: failed })
    return () => void watcher.close()
  } catch {
    failed()
    return null
  }
}
// Driver: wake when a call appears or ends in any grid cell the pickup radius can reach.
// The feed holds no personal data; the server re-checks distance and eligibility on `nearby`.
export function watchOffers(
  around: { latitude: number; longitude: number },
  radius: number,
  changed: () => void,
  failed: () => void,
): { cells: string; stop: Stop } | null {
  if (simulator) return { cells: 'demo', stop: simulator.watchOffers(changed) }
  if (!config.watch) return null
  const cells = cellsAround(around, radius)
  const watchers: { close: () => Promise<unknown> }[] = []
  try {
    for (const cell of cells)
      watchers.push(
        wx.cloud.database().collection('offers').where({ cell }).watch({ onChange: changed, onError: failed }),
      )
  } catch {
    watchers.forEach((w) => void w.close())
    failed()
    return null
  }
  return { cells: cells.join(','), stop: () => watchers.forEach((w) => void w.close()) }
}

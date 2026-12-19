import { config } from '../config'
import { simulator } from './runtime'
import type { Request, Operations } from './contract'

export { simulator }
export const configured = !!(simulator || config.environment)
let offset = 0
export const now = () => Date.now() + offset
async function invoke<K extends keyof Operations>(
  action: K,
  input: Operations[K][0],
): Promise<Operations[K][1]> {
  if (!config.environment) throw Error('平台尚未配置')
  const reply = await wx.cloud.callFunction({ name: 'orders', data: { action, ...input } })
  const result = reply.result as {
    ok: boolean
    message?: string
    data: Operations[K][1]
    serverTime: number
  }
  if (!result?.ok) throw Error(result?.message || '网络异常，请重试')
  offset = result.serverTime - Date.now()
  return result.data
}
export const request: Request = simulator?.request || invoke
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
export function observe(uid: string, id: string, refresh: () => void, failed: () => void) {
  if (simulator || !config.watch) return null
  try {
    const watcher = wx.cloud
      .database()
      .collection('orders')
      .where({ _id: id, passengerOpenid: uid })
      .watch({ onChange: refresh, onError: failed })
    return () => {
      void watcher.close()
    }
  } catch {
    failed()
    return null
  }
}
export function message(e: unknown) {
  return e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : '连接失败，请稍后重试'
}
export function toast(title: string) {
  wx.showToast({ title, icon: 'none' })
}

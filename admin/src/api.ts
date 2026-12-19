import { ref } from 'vue'
const endpoint = import.meta.env.VITE_ADMIN_ENDPOINT
const token = ref('')
export const loggedIn = () => !!token.value
export const logout = () => {
  token.value = ''
}
export type Area = 'dashboard' | 'drivers' | 'passengers' | 'orders' | 'feedback' | 'settings' | 'logs'
export type Action =
  | Area
  | 'login'
  | 'orderDetail'
  | 'exportOrders'
  | 'saveDriver'
  | 'reviewDriver'
  | 'saveSettings'
  | 'driverStatus'
  | 'passengerStatus'
  | 'handleFeedback'
export type Row = { _id: string; [key: string]: string | number | boolean }
export type List = { items: Row[]; more: boolean }
export async function api<T = unknown>(action: Action, body: Record<string, unknown> = {}): Promise<T> {
  if (
    !endpoint ||
    (!/^https:\/\//.test(endpoint) && !(import.meta.env.DEV && /^http:\/\/localhost:/.test(endpoint)))
  )
    throw Error('请先配置管理端服务地址')
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token.value ? { Authorization: 'Bearer ' + token.value } : {}),
    },
    body: JSON.stringify({ ...body, action }),
    signal: AbortSignal.timeout(20000),
  })
  if (r.status === 401) logout()
  const response = await r.json()
  if (!r.ok || !response.data) throw Error(response.message || '请求失败')
  return response.data
}
export async function login(username: string, password: string) {
  token.value = (await api<{ token: string }>('login', { username, password })).token
}

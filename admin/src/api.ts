import { ref } from 'vue'
function configuredEndpoint(value: string | undefined) {
  if (!value) return
  try {
    const url = new URL(value)
    const local = import.meta.env.DEV && url.protocol === 'http:' && url.hostname === 'localhost'
    if ((url.protocol === 'https:' || local) && !url.username && !url.password && !url.hash) return url.href
  } catch {
    // No requests until the operator supplies a valid endpoint.
    return
  }
}
const endpoint = configuredEndpoint(import.meta.env.VITE_ADMIN_ENDPOINT)
const token = ref('')
const allowed = ref<string[]>([])
export const can = (action: string) =>
  allowed.value.includes(action === 'applications' ? 'reviewDriver' : action)
export const loggedIn = () => !!token.value
export const logout = () => {
  allowed.value = []
  token.value = ''
}
export type Area = 'dashboard' | 'drivers' | 'passengers' | 'orders' | 'feedback' | 'settings' | 'logs'
export type Action =
  | Area
  | 'login'
  | 'pendingCount'
  | 'dispatch'
  | 'resolvePickup'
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
  if (!endpoint) throw Error('请先配置管理端服务地址')
  const session = token.value
  const r = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(session ? { Authorization: 'Bearer ' + session } : {}),
    },
    body: JSON.stringify({ ...body, action }),
    signal: AbortSignal.timeout(20000),
  })
  if (r.status === 401 && token.value === session) logout()
  const response = await r.json()
  if (r.ok && token.value !== session) throw Error('请重新登录')
  if (!r.ok || !response.data) throw Error(response.message || '请求失败')
  return response.data
}
export async function login(username: string, password: string) {
  const result = await api<{ token: string; permissions: string[] }>('login', { username, password })
  allowed.value = result.permissions || []
  token.value = result.token
}

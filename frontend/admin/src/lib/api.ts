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
// Counts sign-ins and sign-outs, so a reply to a request made before one is told apart even after
// the token itself was renewed.
let session = 0
const allowed = ref<string[]>([])
export const can = (action: string) => allowed.value.includes(action)
export const loggedIn = () => !!token.value
// Set after a password reset: the account must choose its own password before anything else.
export const mustChangePassword = ref(false)
export const username = ref('')
// Called when the service ends the session, with whether this account was watching for SOS calls.
let ended: (alerts: boolean) => void = () => undefined
export const onSessionEnd = (handler: typeof ended) => (ended = handler)
export const logout = () => {
  session++
  allowed.value = []
  token.value = ''
  mustChangePassword.value = false
}
// Ends the session on the server too, so a copied token stops working. Failures are ignored:
// the local token is cleared either way and expires on its own.
export function revoke() {
  if (token.value) void api('logout').catch(() => undefined)
}
// Paged lists the service returns as { items, more }.
export type Area =
  | 'dashboard'
  | 'applications'
  | 'drivers'
  | 'passengers'
  | 'orders'
  | 'feedback'
  | 'settings'
  | 'logs'
  | 'tickets'
  | 'alerts'
  | 'staff'
  | 'logins'
  | 'announcements'
  | 'feedPosts'
  | 'versions'
  | 'jobs'
  | 'blacklist'
// Every other action name is checked by the service against the account's role.
export type Action = Area | (string & {})
export type Row = { _id: string; [key: string]: string | number | boolean }
export type List = { items: Row[]; more: boolean; total?: number }
export async function api<T = unknown>(action: Action, body: Record<string, unknown> = {}): Promise<T> {
  if (!endpoint) throw Error('请先配置管理端服务地址')
  const current = session
  const bearer = token.value
  const r = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
    },
    body: JSON.stringify({ ...body, action }),
    signal: AbortSignal.timeout(20000),
  })
  if (r.status === 401 && bearer && current === session) {
    const alerts = can('alerts')
    logout()
    ended(alerts)
  }
  const response = await r.json()
  if (r.ok && current !== session) throw Error('请重新登录')
  if (!r.ok || !response.data)
    throw Object.assign(Error(response.message || '请求失败'), { status: r.status })
  return response.data
}
// A signed session lasts two hours. Accounts that watch for SOS calls extend it while the console is
// open, so it does not end silently during a shift; the service stops at twelve hours.
export async function renew() {
  const current = session
  const result = await api<{ token: string }>('renew')
  if (current === session) token.value = result.token
}
export async function login(name: string, password: string) {
  const result = await api<{
    token: string
    permissions: string[]
    mustChangePassword?: boolean
    username?: string
  }>('login', { username: name, password })
  allowed.value = result.permissions || []
  mustChangePassword.value = result.mustChangePassword === true
  username.value = result.username || name
  session++
  token.value = result.token
}

// Shared sign-in state and role routing for every page.
import { request, simulator, toast } from './api'
import type { Role, Place } from '../shared/domain/dispatch'
import type { Session } from '../shared/contracts/orders'

let cached: Session | null = null
let revision = 0
// Keep a preselected pickup in memory for this sign-in only.
let pickup: Place | null = null
export function stagePickup(point: Place | null) {
  pickup = point
}
export function takePickup() {
  const point = pickup
  pickup = null
  return point
}
const key = 'preferred-role'

let prompted = ''
export function olderVersion(installed: string, minimum: string) {
  if (![installed, minimum].every((v) => /^\d+\.\d+\.\d+$/.test(v))) return false
  const actual = installed.split('.').map(Number)
  for (const [i, n] of minimum.split('.').map(Number).entries()) {
    if (actual[i] !== n) return actual[i] < n
  }
  return false
}
function promptUpdate(s: Session) {
  if (!s.version || s.driverOrder || s.passengerOrder || simulator || prompted === s.version.minimum) return
  const version = wx.getAccountInfoSync().miniProgram.version
  if (!olderVersion(version, s.version.minimum)) return
  prompted = s.version.minimum
  wx.showModal({
    title: '请更新小程序',
    content: '最低版本 ' + prompted + '，请退出后重新打开小程序。' + s.version.notes,
    showCancel: false,
  })
}
export async function signIn(): Promise<Session> {
  const attempt = ++revision
  if (!simulator) await wx.requirePrivacyAuthorize({})
  const session = await request('login', {})
  if (attempt === revision) {
    cached = session
    promptUpdate(session)
  }
  return session
}
export function current() {
  return cached
}
// After logout or account deletion: drop every local trace of the account.
export function forget() {
  revision++
  cached = null
  pickup = null
  wx.clearStorageSync()
  wx.setStorageSync('signedOut', true)
}
export function preferredRole(): Role {
  if (simulator) return simulator.role()
  return wx.getStorageSync(key) === 'driver' ? 'driver' : 'passenger'
}
export function setRole(role: Role) {
  wx.setStorageSync(key, role)
  simulator?.changeRole(role)
}
// A home page can open without a switch, for example the driver page while on duty. Remember the
// side actually on screen, or 我的 would offer to switch to the side the user is already on.
export function openedRole(role: Role) {
  if (preferredRole() !== role) setRole(role)
}
// Where a signed-in user belongs. An order in progress always wins over the saved preference.
export function homeFor(s: Session): string {
  if (!s.verified) return '/pages/entry/index'
  if (!s.driver) return '/pages/passenger/index'
  if (s.driverOrder || s.driver.online) return '/pages/driver/index'
  if (s.passengerOrder) return '/pages/passenger/index'
  return preferredRole() === 'driver' ? '/pages/driver/index' : '/pages/passenger/index'
}
// Resolves once the home page opens; rejects if WeChat refuses the navigation.
export function goHome(s: Session) {
  const url = homeFor(s)
  return new Promise<void>((resolve, reject) =>
    wx.reLaunch({
      url,
      success: () => resolve(),
      fail: () => {
        console.error('reLaunch failed', url)
        reject(Error('页面打开失败，请重试'))
      },
    }),
  )
}
export function switchRole(role: Role) {
  if (!simulator && cached) {
    if (role === 'driver' && !cached.driver) return toast('请先完成司机认证')
    if (cached.passengerOrder || cached.driverOrder) return toast('请先完成当前订单')
    if (cached.driver?.online) return toast('请先停止接单')
  }
  const previous = preferredRole()
  setRole(role)
  wx.reLaunch({
    url: role === 'driver' ? '/pages/driver/index' : '/pages/passenger/index',
    fail: () => {
      setRole(previous)
      toast('切换失败，请重试')
    },
  })
}

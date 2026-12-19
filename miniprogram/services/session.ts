// Shared sign-in state and role routing for every page.
import { request, simulator } from './api'
import type { Role } from './dispatch'
import type { Session } from './contract'

let cached: Session | null = null
const key = 'preferred-role'

export async function signIn(): Promise<Session> {
  if (!simulator) await wx.requirePrivacyAuthorize({})
  cached = await request('login', {})
  return cached
}
export function current() {
  return cached
}
// After logout or account deletion: drop every local trace of the account.
export function forget() {
  cached = null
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
// Where a signed-in user belongs. An order in progress always wins over the saved preference.
export function homeFor(s: Session): string {
  if (!s.verified) return '/pages/entry/index'
  if (!s.driver) return '/pages/passenger/index'
  if (s.driverOrder || s.driver.online) return '/pages/driver/index'
  if (s.passengerOrder) return '/pages/passenger/index'
  return preferredRole() === 'driver' ? '/pages/driver/index' : '/pages/passenger/index'
}
export function goHome(s: Session) {
  wx.reLaunch({ url: homeFor(s) })
}
export function switchRole(role: Role) {
  setRole(role)
  wx.reLaunch({ url: role === 'driver' ? '/pages/driver/index' : '/pages/passenger/index' })
}

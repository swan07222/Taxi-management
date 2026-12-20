import type { Status, Place, Role } from './dispatch'
export interface Session {
  uid: string
  needsConsent?: boolean
  verified: boolean
  blocked: boolean
  phone: string
  driver: null | { name: string; plate: string; online: boolean; count: number }
  application: null | { status: 'pending' | 'rejected'; reason: string }
  passengerOrder: string
  driverOrder: string
  radius: number
  announcement: string
  city: string
}
interface Ticket {
  id: string
  status: Status
  createdAt: number
  expiresAt: number
}
export interface Detail extends Ticket {
  pickup: Place
  destination: Place | null
  driver?: { name: string; model: string; plate: string; phone: string; location: Place | null }
  phone?: string
  cancelBy?: Role | 'admin'
  reason?: string
}
export interface Offer {
  id: string
  pickup: string
  destination: string
  // Where the passenger waits, for the map on the incoming-call screen.
  location?: { latitude: number; longitude: number }
  meters: number
  createdAt: number
  expiresAt: number
}
export interface History {
  _id: string
  pickupAddress: string
  destinationAddress?: string
  createdAt: number
  status: Status
}
interface Consent {
  agreed: boolean
  termsVersion: string
}
export interface Operations {
  login: [Record<string, never>, Session]
  sendCode: [Consent & { phone: string }, { resendAfter: number }]
  acceptTerms: [Consent, unknown]
  bindPhone: [Consent & { phone: string; code: string }, { phone: string }]
  apply: [{ name: string; plate: string; model: string }, { status: 'pending' }]
  availability: [{ location: Place }, { available: number }]
  reverse: [{ location: Place }, { address: string }]
  nearby: [{ location: Place }, Offer[]]
  report: [{ location: Place }, { alertActive?: boolean }]
  duty: [{ online: boolean; location?: Place }, unknown]
  create: [{ pickup: Place; destination: Place | null; requestId: string; subscribed: boolean }, Ticket]
  get: [{ id: string }, Detail]
  accept: [{ id: string; location: Place }, Ticket]
  arrive: [{ id: string }, Ticket]
  complete: [{ id: string }, Ticket]
  cancel: [{ id: string; reason?: string }, Ticket]
  history: [{ before?: { createdAt: number; id: string } }, History[]]
  driverAlert: [Record<string, never>, unknown]
  feedback: [{ content: string }, unknown]
  deleteAccount: [Record<string, never>, { deleted: true }]
}
export type Request = <K extends keyof Operations>(
  action: K,
  input: Operations[K][0],
) => Promise<Operations[K][1]>
export interface Simulator {
  request: Request
  // Fake live offer feed: calls back when a demo call appears or ends.
  watchOffers: (changed: () => void) => () => void
  places: Place[]
  role: () => Role
  changeRole: (role: Role) => void
  reset: () => void
  driverLocation: () => Place
}

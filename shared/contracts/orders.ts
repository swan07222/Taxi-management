import type { Status, Place, Role, DispatchMode } from '../domain/dispatch'
import type { Photos, Expiry, PhotoKind, DatedKind } from '../domain/documents'
import type { Fare } from '../domain/fare'
import type { Fault, TicketKind, TicketStatus } from '../domain/quality'
export interface Options {
  cancelReasons: string[]
  declineReasons: string[]
  complaintCategories: string[]
  ratingTags: string[]
  extraReasons: string[]
}
export interface Session {
  uid: string
  needsConsent?: boolean
  verified: boolean
  blocked: boolean
  phone: string
  driver: null | {
    name: string
    plate: string
    online: boolean
    // On duty but taking a break: no calls until resumed.
    paused?: boolean
    count: number
    dailyFare?: number
    dailyMeters?: number
    // Papers past or near their end date; expired papers block taking calls.
    papers?: { expired: DatedKind[]; expiring: DatedKind[] }
    score?: number
    // Staff stopped offers to this driver.
    dispatchOff?: boolean
  }
  // 'disabled': staff stopped this driver, so no new application is offered.
  application: null | { status: 'pending' | 'rejected' | 'disabled'; reason: string }
  passengerOrder: string
  driverOrder: string
  radius: number
  announcement: string
  city: string
  nickname?: string
  dispatchMode?: DispatchMode
  options?: Options
  hotline?: string
  // Release notes and the oldest supported client version.
  version?: { latest: string; minimum: string; notes: string }
}
interface Ticket {
  id: string
  status: Status
  createdAt: number
  expiresAt: number
}
export interface Trip {
  meters: number
  seconds: number
  waitSeconds: number
  fare: Fare
  // The recorded route, [longitude, latitude, time], for the people in the car only. Sent only when
  // the read asks with `routeAfter`, and then only the points recorded after that time.
  route?: [number, number, number][]
}
export interface Detail extends Ticket {
  pickup: Place
  destination: Place | null
  driver?: {
    name: string
    model: string
    plate: string
    phone: string
    location: Place | null
    score?: number
    rating?: number
  }
  phone?: string
  cancelBy?: Role | 'admin'
  reason?: string
  acceptedAt?: number
  arrivedAt?: number
  boardedAt?: number
  completedAt?: number
  // Passenger nickname and note, shown to the assigned driver.
  nickname?: string
  note?: string
  // Before boarding: an estimate from the straight line. From boarding on: the metered trip.
  estimate?: { meters: number; fare: number }
  trip?: Trip
  rated?: boolean
  complained?: boolean
  // Passenger only, while a driver is on the way: cancelling before this time is free.
  freeCancelUntil?: number
  // Passenger only, while pending: a driver cancelled and the call is offered again.
  redispatched?: boolean
  // Passenger only, completed trips: masked contact with the driver works until then (lost items).
  contactUntil?: number
  // Passenger only, completed trips with a driver: whether the driver can be blacklisted, and is.
  blockable?: boolean
  blocked?: boolean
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
  // Pickup to destination, when the passenger gave one.
  estimate?: { meters: number; fare: number }
  note?: string
  // Assigned to this driver: answer by this time or the call passes on.
  assignedUntil?: number
  answerSeconds?: number
}
export interface History {
  _id: string
  pickupAddress: string
  destinationAddress?: string
  createdAt: number
  status: Status
  fare?: { total: number }
  complained?: boolean
}
export interface TicketView {
  id: string
  kind: TicketKind
  orderId: string
  category: string
  content: string
  status: TicketStatus
  fault?: Fault
  resolution?: string
  deduction?: number
  createdAt: number
  resolvedAt?: number
  // Driver side: a complaint about me that I may appeal.
  canAppeal?: boolean
  mine: boolean
}
export interface RatingView {
  // "createdAt-rank": stable and anonymous; pass it back with createdAt as the paging cursor.
  id: string
  stars: number
  tags: string[]
  comment: string
  createdAt: number
}
export interface DriverCenter {
  score: number
  accepted: number
  completed: number
  completionRate: number
  acceptanceRate: number
  rating: number
  ratingCount: number
  cancels: number
  onlineMinutes: number
  rules: string[]
}
export interface FeedPost {
  id: string
  author: string
  staff: boolean
  content: string
  createdAt: number
  // Only on a driver's own posts.
  status?: 'pending' | 'published' | 'rejected' | 'withdrawn'
  reason?: string
}
export interface BlockedDriver {
  id: string
  name: string
  plate: string
  createdAt: number
}
export interface SharedTrip {
  status: Status
  pickup: string
  destination: string
  plate: string
  model: string
  driver: string
  location: Place | null
  updatedAt: number
}
export interface Spot {
  id: string
  name: string
  latitude: number
  longitude: number
}
export interface Application {
  name: string
  plate: string
  model: string
  seats: number
  photos?: Photos
  expiry?: Expiry
  areaId?: string
}
// The applicant's own latest submission, to prefill the form after a rejection.
export interface ApplicationView {
  status: 'none' | 'pending' | 'rejected' | 'active' | 'disabled'
  name: string
  plate: string
  model: string
  seats: number
  photos: Partial<Photos>
  expiry: Partial<Expiry>
  reason: string
  areaId: string
  areas: { id: string; name: string }[]
}
export type SubscriptionEvent = 'accepted' | 'arrived' | 'closed'
export interface ChangeRequest {
  plate?: string
  model?: string
  seats?: number
  photos?: Photos
  expiry?: Expiry
}
export interface Profile {
  name: string
  phone: string
  plate: string
  model: string
  seats: number
  avatar: string
  tags: string[]
  photos: PhotoKind[]
  expiry: Expiry
  papers: { expired: DatedKind[]; expiring: DatedKind[] }
  pending: null | {
    plate: string
    model: string
    seats: number
    photos: PhotoKind[]
    expiry: Expiry
    submittedAt: number
  }
  changeReason: string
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
  apply: [Application, { status: 'pending' }]
  application: [Record<string, never>, ApplicationView]
  profile: [Record<string, never>, Profile]
  reserveUpload: [{ kind: string }, { fileID: string; cloudPath: string }]
  updateProfile: [{ avatar?: string; tags?: string[] }, unknown]
  requestChange: [ChangeRequest, { status: 'pending' }]
  availability: [{ location: Place }, { available: number; announcement?: string }]
  reverse: [{ location: Place }, { address: string }]
  nearby: [{ location: Place }, Offer[]]
  report: [{ location: Place }, { alertActive?: boolean; activeOrder?: boolean }]
  duty: [{ online: boolean; location?: Place }, unknown]
  pause: [{ paused: boolean }, { paused: boolean }]
  create: [
    {
      pickup: Place
      destination: Place | null
      requestId: string
      subscribed: boolean
      subscriptions?: SubscriptionEvent[]
      note?: string
    },
    Ticket,
  ]
  get: [{ id: string; routeAfter?: number }, Detail]
  accept: [{ id: string; location: Place }, Ticket]
  arrive: [{ id: string; location?: Place }, Ticket]
  board: [{ id: string }, Ticket]
  // `location`, the driver's position at drop-off, closes the metered route.
  complete: [{ id: string; location?: Place; extras?: { amount: number; reason: string }[] }, Ticket]
  cancel: [{ id: string; reason?: string }, Ticket]
  decline: [{ id: string; reason: string }, { declined: true }]
  contact: [{ id: string }, { phone: string; masked: boolean }]
  route: [{ from: Place; to: Place }, { points: { latitude: number; longitude: number }[]; meters: number }]
  rate: [{ id: string; stars: number; tags: string[]; comment: string }, unknown]
  complain: [{ id: string; category: string; content: string }, { ticketId: string; duplicate?: boolean }]
  tickets: [Record<string, never>, TicketView[]]
  appeal: [{ ticketId: string; content: string }, { ticketId: string }]
  // `before` as a bare number (strictly older than that createdAt) is still accepted from old clients.
  ratings: [{ before?: number | { createdAt: number; id: string } }, RatingView[]]
  driverStats: [Record<string, never>, DriverCenter]
  // 黑名单: drivers this passenger never wants. A trip is the only way to name a driver to block.
  // 动态: a feed of staff posts and driver posts staff have approved.
  feed: [{ before?: { createdAt: number; id: string } }, { items: FeedPost[]; more: boolean }]
  myPosts: [Record<string, never>, FeedPost[]]
  postFeed: [{ content: string }, { submitted: true }]
  withdrawPost: [{ id: string }, { withdrawn: true }]
  blocklist: [Record<string, never>, BlockedDriver[]]
  blockDriver: [{ id: string }, { blocked: true; driverId: string }]
  unblockDriver: [{ driverId: string }, { removed: true }]
  share: [{ id: string }, { token: string }]
  shared: [{ token: string }, SharedTrip]
  sos: [
    { id?: string; location?: Place; incidentId?: string; freshFix?: boolean },
    { received: true; reporter?: 'driver' | 'passenger' },
  ]
  nickname: [{ nickname: string }, unknown]
  spots: [{ location: Place }, Spot[]]
  help: [Record<string, never>, { faq: { q: string; a: string }[]; hotline: string }]
  history: [{ driver?: boolean; before?: { createdAt: number; id: string } }, History[]]
  driverAlert: [Record<string, never>, unknown]
  feedback: [{ content: string }, unknown]
  deleteAccount: [Record<string, never>, { deleted: true }]
}
export type Request = <K extends keyof Operations>(
  action: K,
  input: Operations[K][0],
) => Promise<Operations[K][1]>

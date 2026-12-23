import type { Request } from '../shared/contracts/orders'
import type { Place, Role } from '../shared/domain/dispatch'

export interface Simulator {
  request: Request
  // Fake live offer feed: calls back when a demo call appears or ends.
  watchOffers: (changed: () => void) => () => void
  role: () => Role
  changeRole: (role: Role) => void
  reset: () => void
  // The phone's position, so the demo runs around it.
  located: (here: Place, driver: boolean) => void
}

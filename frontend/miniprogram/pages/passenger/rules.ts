import type { Detail } from '../../shared/contracts/orders'

export type Phase = 'idle' | 'calling' | 'matched' | 'arrived' | 'riding' | 'done' | 'closed'
export function phaseOf(order: Detail | null): Phase {
  switch (order?.status) {
    case undefined:
      return 'idle'
    case 'pending':
      return 'calling'
    case 'accepted':
      return 'matched'
    case 'arrived':
      return 'arrived'
    case 'riding':
      return 'riding'
    case 'completed':
      return 'done'
    default:
      return 'closed'
  }
}
// A trip remembered on this phone is reopened only to rate it, shortly after drop-off.
const resumeWindow = 2 * 3600000
export function resumable(order: Detail, at: number) {
  return (
    order.status === 'completed' &&
    !order.rated &&
    !!order.completedAt &&
    at - order.completedAt < resumeWindow
  )
}

export function hasAssignedDriver(phase: Phase) {
  return phase === 'matched' || phase === 'arrived' || phase === 'riding'
}

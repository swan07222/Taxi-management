// The service returns zero for sections the staff member cannot open.
export type Counts = {
  pending: number
  alerts: number
  sos: number
  // Driver posts waiting for review; older services do not send it.
  posts?: number
  unacknowledged?: string[]
}

export function sosChanges(previous: Counts | undefined, next: Counts) {
  if (![next.pending, next.alerts, next.sos].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw Error('待处理数量无效')
  const ids = next.unacknowledged
  // Older responses carry just the count. They can trigger the alarm without a list refresh.
  if (ids == null) return { alarm: next.sos > (previous?.sos ?? 0), refresh: false }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw Error('待处理数量无效')

  // Each ID includes the response timestamp, so a re-escalation rings again.
  const prior = previous?.unacknowledged || []
  const known = new Set(prior)
  const alarm = ids.some((id) => !known.has(id))
  return { alarm, refresh: alarm || ids.length !== prior.length }
}

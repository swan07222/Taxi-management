type Stop = () => void
type Open = (changed: Stop, failed: Stop) => Stop | null

// A burst of live wakeups refreshes at most this often (the first one at once).
export const wakeGap = 3000
// Never keep a test or the Mini Program alive just for a pending wakeup.
function later(fn: () => void, ms: number) {
  const timer = setTimeout(fn, ms) as unknown as { unref?: () => void }
  timer.unref?.()
  return timer as unknown as number
}

// Retry from the existing poller. A closed generation cannot wake or close its replacement.
export class Subscription {
  private close: Stop | null = null
  private key = ''
  private revision = 0
  private attempts = 0
  private retryAt = 0
  private openedAt = 0
  private lastWake = 0
  private timer?: number
  get active() {
    return !!this.close
  }
  private release() {
    ++this.revision
    this.close?.()
    this.close = null
  }
  private cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
  stop() {
    this.release()
    this.cancel()
    this.key = ''
    this.retryAt = this.attempts = 0
  }
  ensure(key: string, open: Open, wake: Stop) {
    if (this.key !== key) {
      this.release()
      this.cancel()
      this.key = key
    }
    if (this.active || Date.now() < this.retryAt) return
    // A new socket reconciles on open, which replaces any wakeup still waiting.
    this.cancel()
    const rev = ++this.revision
    const current = () => rev === this.revision
    this.openedAt = Date.now()
    const failed = () => {
      if (!current()) return
      this.release()
      if (Date.now() - this.openedAt > 60000) this.attempts = 0
      const wait = Math.min(60000, 5000 * 2 ** Math.min(this.attempts++, 4))
      this.retryAt = Date.now() + wait + Math.floor(Math.random() * 1000)
      // A gateway restart closes every socket at once. Spread the fallback reads over the backoff
      // window instead of sending them all now: each page keeps its own poll schedule meanwhile.
      const key = this.key
      this.cancel()
      this.timer = later(
        () => {
          this.timer = undefined
          if (this.key === key) wake()
        },
        this.retryAt - Date.now() + Math.floor(Math.random() * wait),
      )
    }
    // Coalesce bursts: one wake at once, then at most one per wakeGap, with jitter.
    const changed = () => {
      if (!current() || this.timer !== undefined) return
      const gap = this.lastWake + wakeGap - Date.now()
      if (gap <= 0) {
        this.lastWake = Date.now()
        wake()
        return
      }
      this.timer = later(
        () => {
          this.timer = undefined
          if (!current()) return
          this.lastWake = Date.now()
          wake()
        },
        gap + Math.floor(Math.random() * 500),
      )
    }
    try {
      const close = open(changed, failed)
      if (current()) this.close = close
      else close?.()
    } catch {
      failed()
    }
  }
}

type Stop = () => void
type Open = (changed: Stop, failed: Stop) => Stop | null

// Retry from the existing poller. A closed generation cannot wake or close its replacement.
export class Subscription {
  private close: Stop | null = null
  private key = ''
  private revision = 0
  private attempts = 0
  private retryAt = 0
  private openedAt = 0
  get active() {
    return !!this.close
  }
  private release() {
    ++this.revision
    this.close?.()
    this.close = null
  }
  stop() {
    this.release()
    this.key = ''
    this.retryAt = this.attempts = 0
  }
  ensure(key: string, open: Open, wake: Stop) {
    if (this.key !== key) {
      this.release()
      this.key = key
    }
    if (this.active || Date.now() < this.retryAt) return
    const rev = ++this.revision
    const current = () => rev === this.revision
    this.openedAt = Date.now()
    const failed = () => {
      if (!current()) return
      this.release()
      if (Date.now() - this.openedAt > 60000) this.attempts = 0
      const wait = Math.min(60000, 5000 * 2 ** Math.min(this.attempts++, 4))
      this.retryAt = Date.now() + wait + Math.floor(Math.random() * 1000)
      wake()
    }
    try {
      const close = open(() => {
        if (current()) wake()
      }, failed)
      if (current()) this.close = close
      else close?.()
    } catch {
      failed()
    }
  }
}

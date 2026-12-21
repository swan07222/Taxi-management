// Small concurrency helpers that replace ad hoc flags in page controllers.

// Invalidates work started before the latest show/hide, so late replies are dropped.
export class Epoch {
  private value = 0
  next() {
    return ++this.value
  }
  get current() {
    return this.value
  }
  stale(token: number) {
    return token !== this.value
  }
}

// A page can open offline or lose connectivity before its initial login finishes.
// Only retry the read that restores the page, never a booking or a driver action.
export class NetworkRecovery {
  private listener?: WechatMiniprogram.OnNetworkStatusChangeCallback
  private timer?: number
  private attempts = 0
  constructor(
    private resume: () => void,
    private disconnected: () => void,
    private switched: () => void,
  ) {}
  start() {
    this.stop()
    let offline = false
    const listener: WechatMiniprogram.OnNetworkStatusChangeCallback = ({ isConnected }) => {
      if (listener !== this.listener) return
      if (!isConnected) {
        if (offline) return
        offline = true
        clearTimeout(this.timer)
        this.disconnected()
      } else if (offline || this.timer !== undefined) this.resume()
      else this.switched()
    }
    this.listener = listener
    wx.onNetworkStatusChange?.(listener)
  }
  ready() {
    this.attempts = 0
  }
  retry() {
    const listener = this.listener
    if (!listener) return
    const delay = Math.min(30000, 2000 * 2 ** Math.min(this.attempts++, 4))
    clearTimeout(this.timer)
    this.timer = setTimeout(
      () => {
        if (listener === this.listener) this.resume()
      },
      delay + Math.floor(Math.random() * 1000),
    ) as unknown as number
  }
  stop() {
    clearTimeout(this.timer)
    this.timer = undefined
    const listener = this.listener
    this.listener = undefined
    if (listener)
      wx.offNetworkStatusChange?.(listener as unknown as WechatMiniprogram.OffNetworkStatusChangeCallback)
  }
}

// Runs one refresh at a time on a schedule; `soon()` asks for the next tick.
export class Poller {
  private timer?: number
  private due = 0
  private revision = 0
  private running?: object
  constructor(
    private work: () => Promise<number>,
    private tick: () => void = () => {},
  ) {}
  start() {
    this.stop()
    this.due = 0
    this.timer = setInterval(() => {
      this.tick()
      if (!this.running && Date.now() >= this.due) void this.fire()
    }, 1000) as unknown as number
  }
  soon() {
    this.revision++
    this.due = 0
  }
  stop() {
    this.revision++
    this.running = undefined
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }
  private async fire() {
    const revision = this.revision
    const run = (this.running = {})
    try {
      // The work returns how long to wait before the next run.
      const delay = await this.work()
      if (revision === this.revision) this.due = Date.now() + delay
    } catch {
      if (revision === this.revision) this.due = Date.now() + 10000
    } finally {
      // A request from the previous page may finish after the new one starts.
      if (this.running === run) this.running = undefined
    }
  }
}

// One user action at a time; reports busy state to the view.
export class Actions {
  private busy = false
  constructor(private setBusy: (busy: boolean) => void) {}
  get running() {
    return this.busy
  }
  async run(fn: () => Promise<void>, failed: (e: unknown) => void | Promise<void>) {
    if (this.busy) return
    this.busy = true
    this.setBusy(true)
    try {
      await fn()
    } catch (e) {
      await failed(e)
    } finally {
      this.busy = false
      this.setBusy(false)
    }
  }
}

// Only the fields that differ from what the page already shows, so a once-a-second repaint
// sends a few bytes (or nothing) instead of the whole screen.
export function changes(shown: Record<string, unknown>, next: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(next))
    if (shown[k] !== next[k] && JSON.stringify(shown[k]) !== JSON.stringify(next[k])) out[k] = next[k]
  return out
}

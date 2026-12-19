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

// Runs one refresh at a time on a schedule; `soon()` asks for the next tick.
export class Poller {
  private timer?: number
  private due = 0
  private running = false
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
    this.due = 0
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
  private async fire() {
    this.running = true
    try {
      // The work returns how long to wait before the next run.
      this.due = Date.now() + (await this.work())
    } catch {
      this.due = Date.now() + 10000
    } finally {
      this.running = false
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
    if (JSON.stringify(shown[k]) !== JSON.stringify(next[k])) out[k] = next[k]
  return out
}

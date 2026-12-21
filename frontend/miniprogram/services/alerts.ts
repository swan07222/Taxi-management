import { config } from '../config'

interface Announcement {
  assignedUntil?: number
  id: string
  text: string
}
interface Speech {
  textToSpeech(options: {
    lang: 'zh_CN'
    tts: boolean
    content: string
    success: (res: { retcode: number; filename: string }) => void
    fail: () => void
  }): void
}
const chime = '/assets/call.mp3'
const rings = 3
const gap = 10000

// New-call alerts for drivers: vibrate, then speak or chime, repeated until the driver reacts.
export class Alerts {
  private audio?: WechatMiniprogram.InnerAudioContext
  private ids = new Set<string>()
  private awake = false
  private repeat?: number
  private speechTimeout?: number
  private speechFile = ''
  private left = 0
  private current: Announcement | null = null
  sound = wx.getStorageSync('driver-sound') !== false
  // Create the player inside a driver's tap so iOS allows later playback, even with the mute switch on.
  prepare() {
    if (this.audio) return
    wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true })
    this.audio = wx.createInnerAudioContext()
    const audio = this.audio
    audio.onError?.(() => {
      // A successful speech response may still reference an unplayable file.
      if (this.audio !== audio || !this.current || !this.sound || !this.speechFile) return
      this.speechFile = ''
      this.play(chime)
    })
    this.audio.src = chime
  }
  reload() {
    this.sound = wx.getStorageSync('driver-sound') !== false
    if (!this.sound) this.audio?.stop()
  }
  toggle() {
    this.sound = !this.sound
    wx.setStorageSync('driver-sound', this.sound)
    if (this.sound) {
      this.prepare()
      this.play(chime)
    } else this.audio?.stop()
  }
  screen(enabled: boolean) {
    if (enabled === this.awake) return
    this.awake = enabled
    wx.setKeepScreenOn({ keepScreenOn: enabled })
  }
  // Returns the first call the driver has not been alerted about yet.
  offers(list: Announcement[]) {
    const key = (o: Announcement) => o.id + ':' + (o.assignedUntil || 0)
    const assigned = list.find((o) => o.assignedUntil)
    const fresh =
      (assigned ? !this.ids.has(key(assigned)) && assigned : list.find((o) => !this.ids.has(key(o)))) || null
    this.ids = new Set(list.map(key))
    if (this.current && !this.ids.has(key(this.current))) this.quiet()
    if (fresh) {
      this.quiet()
      this.current = fresh
      this.left = rings
      this.ring()
      this.repeat = setInterval(() => this.ring(), gap)
    }
    return fresh
  }
  quiet() {
    this.audio?.stop()
    clearTimeout(this.speechTimeout)
    clearInterval(this.repeat)
    this.repeat = undefined
    this.speechFile = ''
    this.current = null
    this.left = 0
  }
  stop() {
    this.quiet()
    this.screen(false)
    this.audio?.destroy()
    this.audio = undefined
  }
  private ring() {
    if (!this.current || this.left <= 0) {
      this.quiet()
      return
    }
    this.left--
    wx.vibrateLong({})
    if (this.sound) this.speak(this.current.text)
  }
  private speak(text: string) {
    if (this.speechFile) return this.play(this.speechFile)
    if (!config.voice) {
      this.play(chime)
      return
    }
    const pending = this.current
    let settled = false
    const play = (file: string) => {
      if (settled || this.current !== pending) return
      settled = true
      clearTimeout(this.speechTimeout)
      if (file !== chime) this.speechFile = file
      if (this.sound) this.play(file)
    }
    // Never wait silently for a slow speech provider.
    this.speechTimeout = setTimeout(() => play(chime), 1800) as unknown as number
    try {
      const plugin = requirePlugin('WechatSI') as Speech
      plugin.textToSpeech({
        lang: 'zh_CN',
        tts: true,
        content: text,
        success: (res) => play(res.retcode === 0 && res.filename ? res.filename : chime),
        fail: () => play(chime),
      })
    } catch {
      play(chime)
    }
  }
  private play(src: string) {
    this.prepare()
    const audio = this.audio!
    audio.stop()
    audio.src = src
    audio.play()
  }
}

// "附近有人叫车，距离440米，人民广场南门"
export function announce(meters: number, pickup: string) {
  const far = meters >= 1000 ? (meters / 1000).toFixed(1) + '公里' : Math.round(meters) + '米'
  return '附近有人叫车，距离' + far + '，' + pickup.replace(/\s*·\s*/g, '')
}

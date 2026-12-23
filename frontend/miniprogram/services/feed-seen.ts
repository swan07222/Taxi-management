// The red dot on 动态: remembers the newest post this phone has shown.
import { request } from './api'

const key = 'feed-seen'
// Tab bars appear often; one look a minute is enough.
const minGap = 60000
let checkedAt = 0
let latest = 0

const seen = () => Number(wx.getStorageSync(key)) || 0

export function markSeen(createdAt: number) {
  latest = Math.max(latest, createdAt)
  if (createdAt > seen()) wx.setStorageSync(key, createdAt)
}

export async function hasUnread(now = Date.now()) {
  if (now - checkedAt >= minGap) {
    checkedAt = now
    try {
      latest = (await request('feed', {})).items[0]?.createdAt || 0
    } catch {
      // No dot is better than an error on a tab bar.
      checkedAt = 0
    }
  }
  return latest > seen()
}

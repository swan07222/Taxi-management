// @ts-check
// Limits and caches for the paid map key. `limit` is a cheap guard inside one warm instance; `shared`
// adds a count in PostgreSQL, so a client spread over many instances meets the same cap.
const { createHash } = require('node:crypto')
const { check } = require('./errors')
const { transact } = require('./repository')

/** @type {Map<string, number[]>} */
const windows = new Map()
// At most `max` calls per user and purpose in `windowMs`.
function limit(key, max, windowMs, now = Date.now()) {
  const recent = (windows.get(key) || []).filter((t) => t > now - windowMs)
  check(recent.length < max, '操作过于频繁，请稍后再试', 'RATE_LIMITED')
  recent.push(now)
  windows.delete(key)
  windows.set(key, recent)
  // Forget the least recently used callers beyond a bounded number.
  if (windows.size > 5000) windows.delete(windows.keys().next().value)
}
// At most `max` calls per key in a fixed window, counted once for every function instance.
async function shared(db, key, max, windowMs) {
  limit(key, max, windowMs)
  // The key names a person. Store a digest, so nothing identifies them after they delete their account.
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
  await transact(db, async (repo, now) => {
    const row = await repo.read('rateLimits', id)
    const current = row && row.since > now - windowMs
    const count = current ? row.count : 0
    check(count < max, '操作过于频繁，请稍后再试', 'RATE_LIMITED')
    await repo.set('rateLimits', id, { since: current ? row.since : now, count: count + 1 })
  })
}
// A small least-recently-used cache with expiry.
function memo(size, ttlMs) {
  /** @type {Map<string, { at: number, value: any }>} */
  const rows = new Map()
  return {
    get(key, now = Date.now()) {
      const hit = rows.get(key)
      if (!hit || hit.at <= now - ttlMs) return undefined
      rows.delete(key)
      rows.set(key, hit)
      return hit.value
    },
    set(key, value, now = Date.now()) {
      rows.delete(key)
      rows.set(key, { at: now, value })
      if (rows.size > size) rows.delete(rows.keys().next().value)
    },
    clear: () => rows.clear(),
  }
}
// Rounded to about 11 m: nearby fixes share one lookup.
const cell = ({ latitude, longitude }) => latitude.toFixed(4) + ',' + longitude.toFixed(4)
const reset = () => windows.clear()
module.exports = { limit, shared, memo, cell, reset }

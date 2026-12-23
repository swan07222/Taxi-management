// @ts-check
// Recommended pickup points and driving routes.
const https = require('node:https')
const { validPlace, distance } = require('../shared/dispatch')
const { place } = require('../shared/records.cjs')
const { check } = require('../core/errors')
const { member } = require('../account/account')
const throttle = require('../core/throttle')

async function spots(db, uid, input) {
  await member(db, uid)
  check(validPlace(input.location), '参数不正确', 'INVALID')
  // Only spots in a box around the caller, so a city with many spots still finds the nearest.
  const { latitude, longitude } = input.location
  const lat = 1500 / 111195,
    lon = lat / Math.max(0.01, Math.cos((latitude * Math.PI) / 180))
  const box = { west: longitude - lon, south: latitude - lat, east: longitude + lon, north: latitude + lat }
  const rows = await db.find(
    'spots',
    { enabled: true, kind: 'pickup', location: db.command.within(box) },
    { limit: 300 },
  )
  return rows
    .map((row) => ({ row, meters: distance(input.location, place(row.location, row.name)) }))
    .filter((x) => x.meters <= 1500)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, 8)
    .map(({ row }) => ({ id: row._id, name: row.name, ...place(row.location, row.name) }))
}
// Driving route from the Tencent WebService when TENCENT_MAP_KEY is set, else the straight line.
function decodePolyline(coors) {
  const c = [...coors]
  for (let i = 2; i < c.length; i++) c[i] = c[i - 2] + c[i] / 1000000
  const points = []
  for (let i = 0; i + 1 < c.length; i += 2) points.push({ latitude: c[i], longitude: c[i + 1] })
  return points
}
function directions(from, to, key) {
  const url = new URL('https://apis.map.qq.com/ws/direction/v1/driving/')
  url.searchParams.set('key', key)
  url.searchParams.set('from', from.latitude + ',' + from.longitude)
  url.searchParams.set('to', to.latitude + ',' + to.longitude)
  return new Promise((resolve, reject) => {
    const req = https.get(url, { signal: AbortSignal.timeout(4000) }, (res) => {
      let buffer = ''
      res.setEncoding('utf8')
      res.on('data', (part) => {
        buffer += part
        if (buffer.length > 1048576) req.destroy(Error('response too large'))
      })
      res.on('end', () => {
        try {
          const json = JSON.parse(buffer)
          const route = json.result?.routes?.[0]
          if (json.status !== 0 || !Array.isArray(route?.polyline)) return reject(Error('route'))
          resolve({ points: decodePolyline(route.polyline), meters: Math.round(route.distance || 0) })
        } catch (error) {
          reject(error)
        }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
  })
}
const routeLimitMeters = 100000
async function route(db, uid, input) {
  await member(db, uid)
  check(validPlace(input.from) && validPlace(input.to), '参数不正确', 'INVALID')
  const straight = {
    points: [input.from, input.to].map(({ latitude, longitude }) => ({ latitude, longitude })),
    meters: Math.round(distance(input.from, input.to)),
  }
  const key = process.env.TENCENT_MAP_KEY
  // Trips in this service are local: a far destination gets the straight line, not a paid lookup.
  if (!key || straight.meters > routeLimitMeters) return straight
  await throttle.shared(db, 'route:' + uid, 20, 60000)
  try {
    return await directions(input.from, input.to, key)
  } catch {
    return straight
  }
}
module.exports = { spots, route, directions, routeLimitMeters }

import type { Place } from '../shared/domain/dispatch'

// include-points fits the anchors exactly, which can cut both icons in half.
// Expand only the camera bounds. Leave the pickup, taxi and distance unchanged.
export function cameraBounds(a: Place, b: Place) {
  const lat = Math.max(0.0006, Math.abs(a.latitude - b.latitude) * 0.4)
  const lng = Math.max(0.0006, Math.abs(a.longitude - b.longitude) * 0.25)
  return [
    { latitude: Math.min(a.latitude, b.latitude) - lat, longitude: Math.min(a.longitude, b.longitude) - lng },
    { latitude: Math.max(a.latitude, b.latitude) + lat, longitude: Math.max(a.longitude, b.longitude) + lng },
  ]
}

import type { DispatchPointKind } from '../../../../shared/domain/dispatch'
export const labels: Record<DispatchPointKind, string> = {
  free: '空车',
  busy: '接驾中',
  // Online drivers who stopped taking new calls; drawn muted.
  paused: '暂停接单',
  pending: '待接单',
  accepted: '已接单',
  arrived: '已到达',
  riding: '行程中',
}
export type Kind = keyof typeof labels
export type Point = {
  kind: Kind
  label: string
  time: number
  latitude: number
  longitude: number
  paused?: boolean
}
export interface Snapshot {
  now: number
  points: Point[]
  disconnected: { plate: string; lastSeenAt: number }[]
  truncated: boolean
  missing: number
}

// The service marks paused drivers with paused: true; a free one is shown as its own kind.
export const normalize = (snapshot: Snapshot): Snapshot => ({
  ...snapshot,
  points: snapshot.points.map((p) => (p.paused && p.kind === 'free' ? { ...p, kind: 'paused' } : p)),
})
// Group dense points of the same type in roughly 100 m cells. The ungrouped view
// remains available for selecting individual vehicles and pickup addresses.
export function cluster(points: Point[]): Point[] {
  const groups = new Map<string, Point[]>()
  for (const point of points) {
    const key = [point.kind, Math.floor(point.latitude * 1100), Math.floor(point.longitude * 820)].join('/')
    const group = groups.get(key)
    if (group) group.push(point)
    else groups.set(key, [point])
  }
  return [...groups.values()].map((group) => {
    const first = group[0]
    if (group.length === 1) return first
    const vehicles = first.kind === 'free' || first.kind === 'busy' || first.kind === 'paused'
    return {
      ...first,
      label: group.length + (vehicles ? ' 辆车' : ' 个上车点') + '（展开查看）',
      latitude: group.reduce((sum, p) => sum + p.latitude, 0) / group.length,
      longitude: group.reduce((sum, p) => sum + p.longitude, 0) / group.length,
      time: Math.max(...group.map((p) => p.time)),
    }
  })
}
// Use the same rectangular bounds for the keyless overview and the street map.
export function frame(points: Point[]) {
  const lat = points.map((p) => p.latitude),
    lon = points.map((p) => p.longitude)
  const north = Math.max(...lat),
    south = Math.min(...lat),
    east = Math.max(...lon),
    west = Math.min(...lon)
  const y = (north + south) / 2,
    x = (east + west) / 2
  const cos = Math.max(0.1, Math.cos((y * Math.PI) / 180))
  const height = Math.max(0.004, north - south, ((east - west) * cos) / 1.5) * 1.24
  const width = (height * 1.5) / cos
  return {
    x,
    y,
    height,
    width,
    positions: points.map((p) => ({
      x: 450 + ((p.longitude - x) * 900) / width,
      y: 300 - ((p.latitude - y) * 600) / height,
    })),
  }
}
type LatLng = object
type Corner = { getLat(): number; getLng(): number }
type MapInstance = {
  getBounds(): { getSouthWest(): Corner; getNorthEast(): Corner }
  destroy(): void
  fitBounds(bounds: object): void
  setCenter(point: LatLng): void
  setZoom(zoom: number): void
}
type MarkerLayer = {
  setGeometries(rows: object[]): void
  on(event: string, cb: (e: { geometry: { id: string } }) => void): void
}
interface SDK {
  LatLng: new (lat: number, lng: number) => LatLng
  LatLngBounds: new (sw: LatLng, ne: LatLng) => object
  Map: new (el: HTMLElement, opts: object) => MapInstance
  MarkerStyle: new (opts: object) => object
  MultiMarker: new (opts: object) => MarkerLayer
}
const sdk = () => (window as Window & { TMap?: SDK }).TMap
let loading: Promise<SDK> | undefined
export function loadMap(key: string) {
  if (loading) return loading
  loading = new Promise<SDK>((resolve, reject) => {
    const library = sdk()
    if (library) return resolve(library)
    const script = document.createElement('script')
    const timer = window.setTimeout(fail, 10000)
    function fail() {
      window.clearTimeout(timer)
      script.remove()
      loading = undefined
      reject(Error('地图未能加载'))
    }
    script.src = 'https://map.qq.com/api/gljs?v=1&key=' + encodeURIComponent(key)
    script.onerror = fail
    script.onload = () => {
      window.clearTimeout(timer)
      const api = sdk()
      if (api) resolve(api)
      else fail()
    }
    document.head.append(script)
  })
  return loading
}
// CSS variables (base.css) so the list, legend and sketch follow the day/night theme.
export const colors: Record<Kind, string> = {
  free: 'var(--k-free)',
  busy: 'var(--k-busy)',
  paused: 'var(--k-paused)',
  pending: 'var(--k-pending)',
  accepted: 'var(--k-accepted)',
  arrived: 'var(--k-arrived)',
  riding: 'var(--k-riding)',
}
// The map renders markers from a data URI, which cannot see CSS variables: read the current values.
function resolved(color: string) {
  const name = /^var\((--[a-z-]+)\)$/.exec(color)?.[1]
  return name ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#6f6f68' : color
}
export function streetMap(api: SDK, el: HTMLElement, first: Point, select: (i: number) => void) {
  const map = new api.Map(el, { center: new api.LatLng(first.latitude, first.longitude), zoom: 14 })
  const styles = Object.fromEntries(
    Object.entries(colors).map(([kind, name]) => {
      const color = resolved(name)
      const edge = resolved('var(--surface)')
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26"><circle cx="13" cy="13" r="11" fill="' +
        color +
        '" stroke="' +
        edge +
        '" stroke-width="3"/></svg>'
      return [
        kind,
        new api.MarkerStyle({
          width: kind === 'free' ? 22 : 26,
          height: kind === 'free' ? 39 : 26,
          anchor: kind === 'free' ? { x: 11, y: 19 } : { x: 13, y: 13 },
          src:
            kind === 'free' ? './driver.png' : 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
        }),
      ]
    }),
  )
  const layer = new api.MultiMarker({ map, styles, geometries: [] })
  layer.on('click', (e) => select(Number(e.geometry.id)))
  return {
    bounds() {
      const bounds = map.getBounds()
      const sw = bounds.getSouthWest(),
        ne = bounds.getNorthEast()
      return { west: sw.getLng(), south: sw.getLat(), east: ne.getLng(), north: ne.getLat() }
    },
    update(points: Point[]) {
      layer.setGeometries(
        points.map((p, i) => ({
          id: String(i),
          styleId: p.kind,
          position: new api.LatLng(p.latitude, p.longitude),
        })),
      )
    },
    fit(points: Point[]) {
      if (!points.length) return
      const { x, y, width, height } = frame(points)
      map.fitBounds(
        new api.LatLngBounds(
          new api.LatLng(y - height / 2, x - width / 2),
          new api.LatLng(y + height / 2, x + width / 2),
        ),
      )
    },
    focus(p: Point) {
      map.setCenter(new api.LatLng(p.latitude, p.longitude))
      map.setZoom(16)
    },
    destroy() {
      map.destroy()
    },
  }
}

// 区域与地图 types shared by the areas view and its editors.
export type Area = {
  _id: string
  name: string
  kind: 'city' | 'key' | 'blocked'
  polygon: [number, number][]
  enabled: boolean
  fare: Record<string, number> | null
  dispatch: { mode?: string; assignSeconds?: number } | null
}
export type Spot = {
  _id: string
  name: string
  kind: 'pickup' | 'hot'
  location: { longitude: number; latitude: number }
  enabled: boolean
}
export type Hot = { count: number; address: string; longitude: number; latitude: number }
export const kinds = { city: '服务城市', key: '重点区域', blocked: '禁止服务区' }

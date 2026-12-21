import { simulator } from './runtime'

// Pick one photo with the camera or album. Resolves '' when the user backs out.
export function choosePhoto(): Promise<string> {
  return new Promise((resolve) =>
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      success: (res) => resolve(res.tempFiles[0]?.tempFilePath || ''),
      fail: () => resolve(''),
    }),
  )
}
// Papers go to cloud storage, readable only by this user and the staff service. The offline demo
// keeps the temporary path instead.
export async function uploadPhoto(path: string, kind: string): Promise<string> {
  if (simulator) return path
  const name = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const result = await wx.cloud.uploadFile({
    cloudPath: 'papers/' + kind + '-' + name + '.jpg',
    filePath: path,
  })
  return result.fileID
}
// Upload every picked photo once and return the file IDs by kind.
export async function uploadAll(picked: Record<string, string>, uploaded: Record<string, string>) {
  const result: Record<string, string> = {}
  for (const [kind, path] of Object.entries(picked)) {
    if (!path) continue
    result[kind] = uploaded[path] || (uploaded[path] = await uploadPhoto(path, kind))
  }
  return result
}

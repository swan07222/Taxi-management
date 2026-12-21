import { request } from './api'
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
  const { cloudPath, fileID } = await request('reserveUpload', { kind })
  const result = await wx.cloud.uploadFile({ cloudPath, filePath: path })
  if (result.fileID !== fileID) throw new Error('上传服务配置错误')
  return result.fileID
}
// Upload every picked photo once and return the file IDs by kind.
export async function uploadAll(picked: Record<string, string>, uploaded: Record<string, string>) {
  const result: Record<string, string> = {}
  for (const [kind, path] of Object.entries(picked)) {
    if (!path) continue
    const key = kind + ':' + path
    result[kind] = uploaded[key] || (uploaded[key] = await uploadPhoto(path, kind))
  }
  return result
}

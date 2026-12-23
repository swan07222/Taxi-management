const { randomUUID } = require('node:crypto')
const { photoKinds } = require('../shared/documents')
const { requireTerms } = require('../core/terms')
const { check } = require('../core/errors')
const { transact } = require('../core/repository')
const { ownedUploads } = require('../shared/postgres/index.cjs')

async function reserveUpload(db, uid, { kind }) {
  check([...photoKinds, 'avatar'].includes(kind), '图片类型无效', 'INVALID')
  const root = process.env.PAPER_STORAGE_ROOT || ''
  check(/^cloud:\/\/[\w.-]+$/.test(root), '上传服务未配置', 'NOT_CONFIGURED')
  return transact(db, async (repo, now) => {
    const user = await repo.read('users', uid)
    check(user?.status === 'active' && user.phone, '请先绑定手机号', 'PHONE_REQUIRED')
    requireTerms(user)
    const pending = await repo.count('uploads', { owner: uid, cleanupAt: repo.command.gt(now) })
    check(pending < 30, '上传次数过多，请稍后重试', 'RATE_LIMITED')
    const cloudPath = 'papers/' + randomUUID() + '.jpg'
    const fileID = root + '/' + cloudPath
    check(
      await repo.add('uploads', fileID, { owner: uid, kind, createdAt: now, cleanupAt: now + 86400000 }),
      '请重新上传',
      'STATE_CHANGED',
    )
    return { cloudPath, fileID }
  })
}

// A signed URL can exist before the object. Read one byte from storage, never a client URL.
async function hasContent(url) {
  if (!url?.startsWith('https://')) return false
  const response = await fetch(url, {
    headers: { Range: 'bytes=0-0' },
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  })
  if (!response.body) return false
  const reader = response.body.getReader()
  try {
    if (response.status !== 206 && response.status !== 200) return false
    return (await reader.read()).value?.length > 0
  } finally {
    await reader.cancel()
  }
}

async function stored(cloud, ids) {
  const { fileList } = await cloud.getTempFileURL({
    fileList: ids.map((fileID) => ({ fileID, maxAge: 60 })),
  })
  const urls = new Map(fileList.filter((f) => f.status === 0).map((f) => [f.fileID, f.tempFileURL]))
  return (await Promise.all(ids.map((id) => hasContent(urls.get(id))))).every(Boolean)
}

async function verifyUploads(db, uid, photos, cloud) {
  const ids = Object.values(photos)
  // Papers are optional. Storage refuses an empty list, so there is nothing to ask it.
  if (!ids.length) return async () => {}
  const requireOwned = async (repo, lock) => {
    const valid = await ownedUploads(repo, uid, photos, lock)
    check(Object.keys(valid).length === ids.length, '图片已失效，请重新上传', 'INVALID')
  }
  // Check only the caller's reservations, outside row locks. Never log temporary URLs.
  await requireOwned(db, false)
  check(await stored(cloud, ids).catch(() => false), '无法确认图片已上传，请重试', 'INVALID')
  // Client storage is create-only. Cleanup can still claim a reservation during the read.
  return async (repo) => {
    await requireOwned(repo, true)
    for (const id of ids) await repo.add('confirmedUploads', id, { confirmedAt: Date.now() })
  }
}
module.exports = { reserveUpload, verifyUploads }

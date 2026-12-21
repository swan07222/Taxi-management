// @ts-check
// Short-lived links to driver papers in WeChat cloud storage. Files stay private to the uploader;
// only this service can mint a link, and only for staff with fleet access.
let cloud
let resolver = async (ids) => {
  if (!cloud) {
    cloud = require('wx-server-sdk')
    cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
  }
  const { fileList } = await cloud.getTempFileURL({
    fileList: ids.map((fileID) => ({ fileID, maxAge: 600 })),
  })
  return Object.fromEntries(
    fileList.filter((f) => f.status === 0 && f.tempFileURL).map((f) => [f.fileID, f.tempFileURL]),
  )
}
/** @param {Record<string, string> | undefined | null} photos */
async function links(photos) {
  const entries = Object.entries(photos || {}).filter(([, id]) => typeof id === 'string' && id)
  if (!entries.length) return {}
  let urls = {}
  try {
    urls = await resolver(entries.map(([, id]) => id))
  } catch {
    // A storage outage must not block the rest of the review screen.
    urls = {}
  }
  return Object.fromEntries(entries.map(([kind, id]) => [kind, urls[id] || '']))
}
/** Tests substitute the storage service. */
function useResolver(fn) {
  resolver = fn
}
module.exports = { links, useResolver }

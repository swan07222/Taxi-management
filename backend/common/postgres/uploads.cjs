// Only expose the exact kind and file ID issued for this account. Submission locks
// the reservations until the driver trigger has marked them in use.
async function ownedUploads(repo, uid, photos, lock = false) {
  const entries = Object.entries(photos || {}).filter(([, id]) => typeof id === 'string' && id)
  if (!uid || !entries.length) return {}
  const rows = []
  if (lock) {
    for (const [, id] of entries) rows.push(await repo.read('uploads', id))
  } else
    rows.push(
      ...(await repo.find(
        'uploads',
        { owner: uid, _id: repo.command.in(entries.map(([, id]) => id)) },
        { limit: entries.length },
      )),
    )
  return Object.fromEntries(
    entries.filter(([kind, id]) =>
      rows.some(
        (r) =>
          r &&
          r._id === id &&
          r.owner === uid &&
          !r.deleting &&
          r.kind === kind &&
          (r.cleanupAt == null || r.cleanupAt > Date.now()),
      ),
    ),
  )
}
module.exports = { ownedUploads }

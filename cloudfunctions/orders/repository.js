function repository(db, tx = db) {
  const doc = (table, id) => tx.collection(table).doc(id)
  return {
    async read(table, id) {
      return (await doc(table, id).get()).data
    },
    async update(table, id, data) {
      await doc(table, id).update({ data })
    },
    async set(table, id, data) {
      await doc(table, id).set({ data })
    },
    async insert(data) {
      return (await tx.collection('orders').add({ data }))._id
    },
    point(p) {
      return new db.Geo.Point(p.longitude, p.latitude)
    },
  }
}
function transact(db, fn) {
  return db.runTransaction((tx) => fn(repository(db, tx), Date.now()))
}
module.exports = { repository, transact }

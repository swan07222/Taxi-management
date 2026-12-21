// Each callback runs on one PostgreSQL connection. External calls belong after commit.
function transact(db, fn) {
  return db.runTransaction((tx) => fn(tx, Date.now()))
}
module.exports = { transact }

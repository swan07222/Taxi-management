// Timer work on calls and trips: expiry, silent drivers, queued notices and stale SMS codes.
module.exports = function lifecycle(run) {
  return {
    // Expired calls whose passenger asked for the 叫车结果 notice and has not been sent one.
    async queueClosedNotices(now, maxAge) {
      const result = await run(
        `UPDATE jdl.orders SET "notifyPending"=true, "notifyEvent"='closed', "notifyAt"=$1, "notifyAttempts"=0
          WHERE status='expired' AND "expiredAt" > $2 AND subscriptions ? 'closed'
          AND "notifyEvent" IS DISTINCT FROM 'closed'`,
        [now, now - maxAge],
      )
      return result.rowCount
    },
    async clearExpiredCodes(cutoff) {
      const result = await run(
        `WITH due AS (
        SELECT _id FROM jdl."smsCodes" WHERE "expiresAt" <= $1
        ORDER BY "expiresAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
      ) UPDATE jdl."smsCodes" s SET phone=NULL, hash=NULL, challenge=NULL, tries=NULL, "expiresAt"=NULL
        FROM due WHERE s._id=due._id`,
        [cutoff],
      )
      return result.rowCount
    },
    // Map lookup counts from windows that ended long ago.
    async clearRateLimits(cutoff) {
      const result = await run(
        `DELETE FROM jdl."rateLimits" WHERE _id IN (
          SELECT _id FROM jdl."rateLimits" WHERE since <= $1 LIMIT 1000 FOR UPDATE SKIP LOCKED
        )`,
        [cutoff],
      )
      return result.rowCount
    },
    // Each batch is a single atomic statement. Skip reservations being changed
    // by another request. Never clear a passenger's replacement reservation.
    async expireBatch(cutoff, limit) {
      const result = await run(
        `WITH due AS MATERIALIZED (
        SELECT o._id, u._id AS passenger FROM jdl.orders o
        JOIN jdl.users u ON u._id=o."passengerOpenid" AND u."activeOrderId"=o._id
        WHERE o.status='pending' AND o."expiresAt" <= $1 AND o."driverId" IS NULL
        ORDER BY o."expiresAt", o._id LIMIT $2 FOR UPDATE OF o,u SKIP LOCKED
      ), expired AS (
        UPDATE jdl.orders o SET status='expired', "expiredAt"=$1
        FROM due WHERE o._id=due._id RETURNING o._id
      ), released AS (
        UPDATE jdl.users u SET "activeOrderId"=NULL FROM due WHERE u._id=due.passenger
      ), withdrawn AS (
        DELETE FROM jdl.offers f USING due WHERE f._id=due._id
      ) SELECT count(*)::int AS total FROM expired`,
        [cutoff, limit],
      )
      return result.rows[0].total
    },
    // Due calls the batch cannot take because their reservations disagree: the passenger points
    // elsewhere, or a pending call names a driver. Release only reservations that point at the call.
    async expireLeftovers(cutoff, limit) {
      const result = await run(
        `WITH due AS MATERIALIZED (
        SELECT o._id, o."passengerOpenid" AS passenger, o."driverId" AS driver FROM jdl.orders o
        WHERE o.status='pending' AND o."expiresAt" <= $1 AND (o."driverId" IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM jdl.users u WHERE u._id=o."passengerOpenid" AND u."activeOrderId"=o._id))
        ORDER BY o."expiresAt", o._id LIMIT $2 FOR UPDATE OF o SKIP LOCKED
      ), expired AS (
        UPDATE jdl.orders o SET status='expired', "expiredAt"=$1
        FROM due WHERE o._id=due._id RETURNING o._id
      ), released AS (
        UPDATE jdl.users u SET "activeOrderId"=NULL FROM due
        WHERE u._id=due.passenger AND u."activeOrderId"=due._id
      ), freed AS (
        UPDATE jdl.drivers d SET "activeOrderId"=NULL FROM due
        WHERE d._id=due.driver AND d."activeOrderId"=due._id
      ), idle AS (
        UPDATE jdl."driverPresence" p SET "activeOrderId"=NULL FROM due
        WHERE p._id=due.driver AND p."activeOrderId"=due._id
      ), withdrawn AS (
        DELETE FROM jdl.offers f USING due WHERE f._id=due._id
      ) SELECT _id FROM expired ORDER BY _id`,
        [cutoff, limit],
      )
      return result.rows.map((row) => row._id)
    },
    // Running trips whose driver stopped reporting: no fresh presence since `cutoff`, and no
    // lost-telemetry alert raised since then.
    async silentTrips(cutoff, limit) {
      const result = await run(
        `SELECT o._id FROM jdl.orders o LEFT JOIN jdl."driverPresence" p ON p._id = o."driverId"
          WHERE o.status = 'riding' AND o."boardedAt" <= $1
          AND coalesce(p."lastSeenAt", 0) < $1
          AND coalesce(o."silentAlertAt", 0) < greatest(coalesce(p."lastSeenAt", 0), o."boardedAt")
          ORDER BY o."boardedAt" LIMIT $2`,
        [cutoff, limit],
      )
      return result.rows.map((row) => row._id)
    },
  }
}

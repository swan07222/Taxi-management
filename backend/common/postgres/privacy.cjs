// Account erasure, uploaded files and call recordings.
// Older SOS rows recorded the caller only in the detail text.
const driverSos = `kind='sos' AND (reporter='driver' OR (reporter IS NULL AND detail LIKE '司机发起紧急求助%'))`

module.exports = function privacy(run) {
  return {
    async recordDeletion(uid, at) {
      await run(
        `INSERT INTO jdl_control."deletionLog" (_id,"requestedAt") VALUES ($1,$2)
        ON CONFLICT (_id) DO UPDATE SET "requestedAt"=greatest("deletionLog"."requestedAt",excluded."requestedAt")`,
        [uid, at],
      )
    },
    async detachUploads(uid, now) {
      const result = await run(
        `UPDATE jdl.uploads SET owner=NULL,deleting=true,"cleanupAt"=$2
        WHERE owner=$1 RETURNING _id`,
        [uid, now],
      )
      return result.rows.map((row) => row._id)
    },
    async claimUploads(now) {
      const result = await run(
        `WITH due AS (SELECT _id FROM jdl.uploads WHERE "cleanupAt"<=$1
        ORDER BY "cleanupAt" LIMIT 30 FOR UPDATE SKIP LOCKED)
        UPDATE jdl.uploads u SET deleting=true,owner=NULL,"cleanupAt"=$1::bigint+300000
        FROM due WHERE due._id=u._id RETURNING u._id`,
        [now],
      )
      return result.rows.map((row) => row._id)
    },
    // Driver-only calls have no passenger link. Scrub them before detaching the driver.
    async eraseDriverSos(driverId, uid) {
      await run(
        `UPDATE jdl.alerts SET location=NULL, "locationVersion"=0, "locationErased"=true,
        detail='司机发起紧急求助'
        WHERE "driverId"=$1 AND ${driverSos}
        AND EXISTS (SELECT 1 FROM jdl.drivers WHERE _id=$1 AND "boundOpenid"=$2)`,
        [driverId, uid],
      )
    },
    // The driver row outlives the account, so its 动态 posts are taken down and blanked here.
    async eraseDriverPosts(driverId) {
      await run(
        `UPDATE jdl."feedPosts" SET status='withdrawn', content='已注销', reason='' WHERE "driverId"=$1`,
        [driverId],
      )
    },
    // Keep the ownership predicate even though the deleting account is locked.
    async anonymize(name, ids, uid) {
      if (!ids.length) return
      // Trips keep fare, times and driver for accounting; places are cut to about 1 km and every
      // free text the person wrote, their route, share link and masked number are erased.
      const coarse = (c) =>
        'point(round(' + c + '[0]::numeric,2)::float8,round(' + c + '[1]::numeric,2)::float8)'
      const gone = "'已注销'"
      const sql = {
        orders:
          'UPDATE jdl.orders SET "passengerOpenid"=NULL, "passengerPhone"=\'\', note=NULL, route=NULL,' +
          ' contacts=NULL, "shareToken"=NULL, "shareUntil"=NULL, "privacyNumber"=NULL, "privacyBinding"=NULL, "privacyUntil"=NULL,' +
          ' "pickupAddress"=' +
          gone +
          ', pickup=' +
          coarse('pickup') +
          ',' +
          ' "destinationAddress"=CASE WHEN "destinationAddress" IS NULL THEN NULL ELSE ' +
          gone +
          ' END,' +
          ' destination=CASE WHEN destination IS NULL THEN NULL ELSE ' +
          coarse('destination') +
          ' END' +
          ' WHERE "passengerOpenid"=$1',
        feedback: 'UPDATE jdl.feedback SET openid=NULL, content=' + gone + ' WHERE openid=$1',
        ratings: 'UPDATE jdl.ratings SET "passengerOpenid"=NULL, comment=\'\' WHERE "passengerOpenid"=$1',
        // What the person wrote is erased; staff keep the category, outcome and history.
        tickets: 'UPDATE jdl.tickets SET "fromOpenid"=NULL, content=' + gone + ' WHERE "fromOpenid"=$1',
        ticketsAbout: 'UPDATE jdl.tickets SET "passengerOpenid"=NULL WHERE "passengerOpenid"=$1',
        alerts: `UPDATE jdl.alerts SET "passengerOpenid"=NULL,
          location=CASE WHEN ${driverSos} THEN location END,
          "locationVersion"=CASE WHEN ${driverSos} THEN "locationVersion" ELSE 0 END,
          "locationErased"=CASE WHEN ${driverSos} THEN "locationErased" ELSE kind='sos' END,
          detail=CASE WHEN ${driverSos} THEN detail WHEN kind='sos' THEN split_part(detail,'，位置 ',1)
          ELSE regexp_replace(detail, '-?\\d{1,3}\\.\\d{3,}', '…', 'g') END WHERE "passengerOpenid"=$1`,
      }
      if (!Object.hasOwn(sql, name)) throw Error('Unexpected cleanup target')
      await run(sql[name] + ' AND _id = ANY($2::text[])', [uid, ids])
    },
    // Lock the resolved order before the upsert so erasure either scrubs this write
    // or completes first and makes the order ineligible, including historical matches.
    async saveRecording(bindingId, callId, url, seconds, now) {
      const result = await run(
        `WITH matched AS (
           SELECT _id FROM jdl.orders WHERE "passengerOpenid" IS NOT NULL AND _id=coalesce(
             (SELECT _id FROM jdl.orders WHERE "privacyBinding"=$2 AND "privacyUntil">$6::bigint-86400000 LIMIT 1),
             (SELECT "orderId" FROM jdl."recordingBindings" WHERE _id=$2 AND "expiresAt">$6)
           ) FOR SHARE
         )
         INSERT INTO jdl.recordings AS prior (_id,"orderId","callId",url,seconds,"createdAt")
         VALUES ($1, (SELECT _id FROM matched), $3, CASE WHEN EXISTS (SELECT 1 FROM matched) THEN $4 END, $5, $6)
         ON CONFLICT (_id) DO UPDATE SET "orderId"=coalesce(prior."orderId",excluded."orderId"),
           url=CASE WHEN excluded."orderId" IS NULL THEN prior.url ELSE excluded.url END,
           seconds=excluded.seconds, "createdAt"=excluded."createdAt"
         WHERE prior."orderId" IS NULL OR excluded."orderId" IS NULL OR prior."orderId"=excluded."orderId"`,
        ['call:' + callId, bindingId, callId, url, seconds, now],
      )
      return result.rowCount === 1
    },
    async clearRecordingBindings(cutoff) {
      // The trigger retains the original deadline for delayed callbacks. Leave
      // in-flight claims alone and discard legacy bindings with no known expiry.
      await run(
        `WITH due AS (
          SELECT _id FROM jdl.orders WHERE "privacyBinding" IS NOT NULL AND "privacyBinding" NOT LIKE 'claim:%'
            AND ("privacyUntil" IS NULL OR "privacyUntil" <= $1)
          ORDER BY "privacyUntil" NULLS FIRST LIMIT 1000 FOR UPDATE SKIP LOCKED
        ) UPDATE jdl.orders o SET "privacyBinding"=NULL, "privacyNumber"=NULL, "privacyUntil"=NULL
          FROM due WHERE o._id=due._id`,
        [cutoff],
      )
      await run(
        `DELETE FROM jdl."recordingBindings" WHERE _id IN (
          SELECT _id FROM jdl."recordingBindings" WHERE "expiresAt" <= $1 ORDER BY "expiresAt" LIMIT 1000
        )`,
        [cutoff],
      )
    },
  }
}

// Matching calls with drivers: the nearby search, assignment candidates and driver alerts.
const { decode } = require('./schema.cjs')

module.exports = function dispatch(run, postgis) {
  // Index-assisted prefilter around point($1,$2) within $3 metres. The exact inclusive
  // jdl.metres predicate still decides eligibility.
  function near(key, point, args) {
    // Two metres cover sphere radius differences. The exact predicate still decides eligibility.
    if (postgis)
      return (
        ' AND public.ST_DWithin(jdl.search_point(' +
        key +
        '),jdl.search_point(point($1,$2)),$3::double precision + 2,false)'
      )
    const radius = args[2]
    const delta = ((radius / 6371000) * 180) / Math.PI
    const lon = delta / Math.cos(((Math.abs(point.latitude) + delta) * Math.PI) / 180)
    if (!(lon > 0 && Math.abs(point.longitude) + lon < 180 && Math.abs(point.latitude) + delta < 90))
      return ''
    const lo = '$' + args.push('(' + (point.longitude - lon) + ',' + (point.latitude - delta) + ')')
    const hi = '$' + args.push('(' + (point.longitude + lon) + ',' + (point.latitude + delta) + ')')
    return ' AND ' + key + ' <@ box(' + lo + '::point,' + hi + '::point)'
  }
  // Drivers a call may go to. SQL counterpart of `serves` in shared/domain/dispatch.ts.
  function driverFilter(areaId, zoneId, args) {
    if (!areaId) return ''
    const allowed = '$' + args.push([areaId, zoneId].filter(Boolean))
    return ` AND (d."areaId" IS NULL OR d."areaId"='' OR d."areaId"=ANY(${allowed}::text[]))`
  }
  // Calls a driver limited to one area may take.
  function callFilter(areaId, args) {
    if (!areaId) return ''
    const area = '$' + args.push(areaId)
    return ` AND (o."areaId" IS NULL OR o."areaId"='' OR o."areaId"=${area} OR o."zoneId"=${area})`
  }
  // The key area's 派单 mode, else the city's. Matches rulesFor in the orders service.
  const areaMode = (order) =>
    ['zoneId', 'areaId']
      .map((key) => `(SELECT nullif(a.dispatch->>'mode','') FROM jdl.areas a WHERE a._id=${order}."${key}")`)
      .join(',')
  // SQL counterpart of expiryState. Dates are validated ISO calendar days, not instants.
  const validPapers = (day) => `NOT EXISTS (SELECT 1 FROM jsonb_each_text(d.expiry) e
    WHERE e.key IN ('license','vehicleLicense','permit','insurance') AND e.value < ${day})`
  const chinaDay = (now) => new Date(now + 28800000).toISOString().slice(0, 10)
  return {
    // Claim at most five opt-ins once per booking or assigned offer. A retry cannot spend another subscription.
    async claimAlerts(id, now, assignment = undefined) {
      const result = await run(
        `WITH booking AS (
        UPDATE jdl.orders SET "alertsChecked"=true WHERE _id=$1 AND status='pending' AND NOT "alertsChecked" AND "expiresAt">$2
        AND ($4::text IS NULL OR ("assignedTo"=$4 AND "assignedUntil"=$5 AND "assignedUntil">$2))
        RETURNING *
      ), candidates AS (
        SELECT p._id,d."boundOpenid" AS recipient
        FROM booking b JOIN jdl."driverPresence" p ON p."alertUntil">$2
        JOIN jdl.drivers d ON p._id=d._id CROSS JOIN jdl.settings s
        WHERE s._id='default' AND p.online AND d.online AND d.status='active' AND d."dispatchEnabled"
        AND NOT d.paused AND p.status='active' AND p."activeOrderId" IS NULL AND ${validPapers('$3')}
        AND (b."areaId" IS NULL OR d."areaId" IS NULL OR d."areaId" IN (b."areaId",b."zoneId"))
        AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."driverId"=d._id AND x."orderId"=b._id)
        AND NOT EXISTS (SELECT 1 FROM jdl."driverBlocks" k WHERE k."driverId"=d._id AND k."passengerOpenid"=b."passengerOpenid")
        AND ((b."assignedTo"=d._id AND b."assignedUntil">$2) OR
          ((b."assignedTo" IS NULL OR b."assignedUntil"<=$2) AND
          coalesce(${areaMode('b')},s.dispatch->>'mode','grab')<>'assign'))
        AND d."activeOrderId" IS NULL AND d."boundOpenid"<>b."passengerOpenid"
        AND p."lastSeenAt">=$2::bigint-60000
        AND jdl.metres(p.location,b.pickup)<=least(s."radiusMeters",2500)+1e-7
        ORDER BY jdl.metres(p.location,b.pickup),p._id LIMIT 5 FOR UPDATE OF p SKIP LOCKED
      ) UPDATE jdl."driverPresence" p SET "alertUntil"=NULL FROM candidates c WHERE p._id=c._id RETURNING c.recipient`,
        [id, now, chinaDay(now), assignment?.driverId ?? null, assignment?.assignedUntil ?? null],
      )
      return result.rows
    },
    // Drivers who could take an assigned call: on duty, free, fresh location, inside the radius,
    // not the passenger and not already tried. Ranked by the caller.
    // A driver holding a live offer on another call is busy until it is answered or lapses. Those
    // drivers are read once: a correlated check can rescan every waiting call for each driver.
    async candidates(
      point,
      radius,
      cutoff,
      exclude,
      uid,
      now = Date.now(),
      areaId = '',
      orderId = '',
      zoneId = '',
    ) {
      const args = [
        point.longitude,
        point.latitude,
        radius,
        cutoff,
        exclude,
        uid,
        now,
        orderId,
        chinaDay(now),
      ]
      const result = await run(
        `SELECT d._id, d.name,d.plate, d.score, d.stats, d."areaId", coalesce(greatest(d."lastTripAt", d."onlineSince"), 0) AS since,
          jdl.metres(p.location, point($1,$2)) AS meters
        FROM jdl."driverPresence" p JOIN jdl.drivers d ON d._id = p._id
        WHERE p.online AND d.online AND NOT d.paused AND d.status = 'active' AND d."dispatchEnabled"
          AND d."activeOrderId" IS NULL AND p."lastSeenAt" >= $4 AND d."boundOpenid" <> $6
          AND NOT (d._id = ANY($5::text[])) AND p.status='active' AND p."activeOrderId" IS NULL
          AND ${validPapers('$9')}
          AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."orderId"=$8 AND x."driverId"=d._id)
          AND NOT EXISTS (SELECT 1 FROM jdl."driverBlocks" k WHERE k."passengerOpenid"=$6 AND k."driverId"=d._id)
          ${driverFilter(areaId, zoneId, args)}
          AND d._id <> ALL(ARRAY(SELECT o."assignedTo" FROM jdl.orders o WHERE o.status = 'pending'
            AND o."assignedTo" IS NOT NULL AND o."assignedUntil" > $7))` +
          near('p.location', point, args) +
          ` AND jdl.metres(p.location, point($1,$2)) <= $3::double precision + 1e-7
        ORDER BY meters, d._id LIMIT 50`,
        args,
      )
      return result.rows
    },
    // 指派 calls nobody holds, last searched before `before`. Calls in 抢单 mode never record a
    // search, so they are not picked up here.
    async unassignedCalls(now, before, limit) {
      const result = await run(
        `SELECT _id FROM jdl.orders WHERE status = 'pending' AND "assignedTo" IS NULL
          AND "assignCheckedAt" IS NOT NULL AND "assignCheckedAt" <= $2 AND "expiresAt" > $1
          ORDER BY "assignCheckedAt" LIMIT $3`,
        [now, before, limit],
      )
      return result.rows.map((row) => row._id)
    },
    // Assigned calls whose driver did not answer in time.
    async staleAssignments(now, limit) {
      const result = await run(
        `SELECT _id FROM jdl.orders WHERE status = 'pending' AND "assignedTo" IS NOT NULL
          AND "assignedUntil" <= $1 AND "expiresAt" > $1 ORDER BY "assignedUntil" LIMIT $2`,
        [now, limit],
      )
      return result.rows.map((row) => row._id)
    },
    // Offers exclude calls held by another driver and calls this driver declined. With
    // `assignedOnly` (assignment mode) a driver sees only the calls assigned to them.
    async nearby(
      availability,
      point,
      radius,
      cutoff,
      uid,
      driverId = '',
      assignedOnly = false,
      areaId = '',
      mode = 'grab',
    ) {
      const key = availability ? 'location' : 'pickup'
      const args = [point.longitude, point.latitude, radius, cutoff]
      const metres = 'jdl.metres(' + key + ',point($1,$2))'
      let sql = availability
        ? `SELECT count(*)::int AS available FROM jdl."driverPresence" WHERE status='active' AND online AND "activeOrderId" IS NULL AND "lastSeenAt">=$4`
        : `SELECT _id,pickup,"pickupAddress","destinationAddress","createdAt","expiresAt",note,"estimateMeters","fareRule",
          "assignedTo","assignedUntil","areaId","zoneId",${metres} AS meters FROM jdl.orders o WHERE status='pending' AND "expiresAt">$4
          AND "passengerOpenid"<>$5 AND ${assignedOnly ? '"assignedTo" = $6 AND "assignedUntil" > $4' : '("assignedTo" IS NULL OR "assignedTo" = $6 OR "assignedUntil" <= $4)'}
          AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."orderId" = o._id AND x."driverId" = $6)
          AND NOT EXISTS (SELECT 1 FROM jdl."driverBlocks" k WHERE k."passengerOpenid" = o."passengerOpenid" AND k."driverId" = $6)`
      if (!availability) {
        args.push(uid, driverId)
        sql += callFilter(areaId, args)
        // Match rulesFor even for existing bookings in a now-disabled area.
        // The separate direct lookup already requires a live assignment to this driver.
        if (!assignedOnly)
          sql += ` AND (("assignedTo"=$6 AND "assignedUntil">$4)
          OR coalesce(${areaMode('o')},$${args.push(mode)}::text) <> 'assign')`
      }
      sql += near(key, point, args)
      sql += ' AND ' + metres + ' <= $3::double precision + 1e-7'
      if (!availability) sql += ' ORDER BY meters,"createdAt",_id LIMIT 50'
      return (await run(sql, args)).rows.map(decode)
    },
  }
}

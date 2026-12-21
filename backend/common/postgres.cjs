// Synced to both cloud functions and the live gateway by scripts/sync-packages.cjs.
const { randomUUID } = require('node:crypto')
const { setTimeout: pause } = require('node:timers/promises')
const { Pool, types } = require('pg')
const relations = new Set([
  'users',
  'drivers',
  'driverPresence',
  'orders',
  'offers',
  'settings',
  'admins',
  'adminLogs',
  'feedback',
  'smsCodes',
  'smsPhones',
  'smsBudget',
  'rateLimits',
  'declines',
  'ratings',
  'tickets',
  'alerts',
  'areas',
  'spots',
  'announcements',
  'staffRoles',
  'adminLogins',
  'dictionary',
  'appVersions',
  'blacklist',
  'maintenanceJobs',
  'recordings',
  'recordingBindings',
  'uploads',
  'confirmedUploads',
  'retiredBindings',
  'deletionLog',
])
const links = new Set([
  'driverId',
  'applicationId',
  'activeOrderId',
  'passengerOpenid',
  'boundOpenid',
  'boundTo',
  'openid',
  'assignedTo',
  'areaId',
  'orderId',
  'parentId',
  'assignee',
  'handledBy',
  'fromOpenid',
  'adminId',
])
const points = new Set(['location', 'pickup', 'destination'])
// jsonb columns. Arrays of numbers stay native bigint[] columns.
const json = new Set([
  'requests',
  'photos',
  'expiry',
  'tags',
  'changes',
  'fare',
  'route',
  'targets',
  'stats',
  'adjustments',
  'contacts',
  'polygon',
  'dispatch',
  'faceCheck',
  'permissions',
  'scope',
  'items',
  'history',
  'faq',
  'fareRule',
  'subscriptions',
])
function column(name) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw Error('Invalid column')
  return '"' + name + '"'
}
function table(name) {
  if (!relations.has(name)) throw Error('Unknown relation')
  return (['maintenanceJobs', 'deletionLog'].includes(name) ? 'jdl_control.' : 'jdl.') + column(name)
}
function encode(key, value) {
  if ((links.has(key) || key === 'phone') && value === '') return null
  if (points.has(key) && value) return '(' + value.longitude + ',' + value.latitude + ')'
  if (json.has(key) && value !== undefined && value !== null) return JSON.stringify(value)
  return value
}
function decode(row) {
  if (!row) return null
  for (const [key, value] of Object.entries(row)) {
    if (value === null) {
      if (links.has(key)) row[key] = ''
      else delete row[key]
    } else if (points.has(key)) row[key] = { longitude: value.x, latitude: value.y }
  }
  return row
}
const compare = (op) => (value) => (key, bind) => column(key) + ' ' + op + ' ' + bind(value)
const combine = (op) => (queries) => (bind) =>
  '(' + queries.map((q) => where(q, bind)).join(' ' + op + ' ') + ')'
const command = {
  lt: compare('<'),
  lte: compare('<='),
  gte: compare('>='),
  gt: compare('>'),
  and: combine('AND'),
  or: combine('OR'),
  range: (lo, hi) => (key, bind) =>
    column(key) + ' >= ' + bind(lo) + ' AND ' + column(key) + ' < ' + bind(hi),
  in: (values) => (key, bind) => column(key) + ' = ANY(' + bind(values) + '::text[])',
  // Case-insensitive substring match. LIKE wildcards in the input are matched literally.
  contains: (text) => (key, bind) =>
    column(key) + " ILIKE '%' || " + bind(String(text).replace(/[\\%_]/g, (c) => '\\' + c)) + " || '%'",
  within:
    ({ west, south, east, north }) =>
    (key, bind) =>
      column(key) +
      ' <@ box(point(' +
      bind(west) +
      ',' +
      bind(south) +
      '),point(' +
      bind(east) +
      ',' +
      bind(north) +
      '))',
}
function where(query, bind) {
  if (typeof query === 'function') return query(bind)
  return (
    Object.entries(query)
      .map(([key, val]) => {
        if (typeof val === 'function') return val(key, bind)
        const v = encode(key, val)
        return column(key) + (v === null ? ' IS NULL' : ' = ' + bind(v))
      })
      .join(' AND ') || 'TRUE'
  )
}
// Configuration and reference tables are read but never locked inside a transaction. Some service
// roles may only SELECT them, and FOR UPDATE needs UPDATE privilege; locking them would also
// serialise every accept in an area on its one areas row.
const unlocked = new Set([
  'settings',
  'areas',
  'spots',
  'announcements',
  'dictionary',
  'appVersions',
  'blacklist',
  'deletionLog',
])
// Older SOS rows recorded the caller only in the detail text.
const driverSos = `kind='sos' AND (reporter='driver' OR (reporter IS NULL AND detail LIKE '司机发起紧急求助%'))`

function repository(client, locked = false, postgis = false) {
  const run = (sql, values) => client.query(sql, values)
  async function find(name, filter, options = {}) {
    const params = [],
      bind = (v) => '$' + params.push(v)
    const fields = options.count ? 'count(*)::int AS total' : options.fields?.map(column).join(',') || '*'
    let sql = 'SELECT ' + fields + ' FROM ' + table(name) + ' WHERE ' + where(filter, bind)
    if (options.sort)
      sql +=
        ' ORDER BY ' +
        options.sort.map(([k, dir]) => column(k) + (dir === 'desc' ? ' DESC' : ' ASC')).join(',')
    if (!options.count && options.limit !== null)
      sql += ' LIMIT ' + bind(options.limit ?? 20) + ' OFFSET ' + bind(options.offset ?? 0)
    return (await run(sql, params)).rows.map(decode)
  }
  async function put(name, id, fields, replace) {
    const keys = Object.keys(fields)
    const values = [id, ...keys.map((k) => encode(k, fields[k]))]
    let sql =
      'INSERT INTO ' +
      table(name) +
      ' (_id,' +
      keys.map(column).join(',') +
      ') VALUES (' +
      values.map((_, i) => '$' + (i + 1)).join(',') +
      ')'
    if (replace) {
      // Replace, including clearing the prior SMS challenge or deleted account fields.
      const reset = {
        smsCodes: ['phone', 'hash', 'challenge', 'tries', 'expiresAt'],
        users: [
          'phone',
          'driverId',
          'applicationId',
          'activeOrderId',
          'sharedPhone',
          'calls',
          'cancels',
          'requests',
          'feedbackTimes',
          'lastRequestId',
          'lastOrderId',
          'termsVersion',
          'acceptedAt',
          'blocked',
          'token',
        ],
        drivers: ['reason', 'submittedAt', 'reviewedAt', 'activeOrderId'],
      }
      const cols = new Set([...keys, ...(reset[name] || [])])
      sql +=
        ' ON CONFLICT (_id) DO UPDATE SET ' +
        [...cols].map((k) => column(k) + '=EXCLUDED.' + column(k)).join(',')
    }
    await run(sql, values)
    return id
  }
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
  function areaFilter(alias, areaId, args) {
    if (!areaId) return ''
    const field = alias + '."areaId"'
    return ` AND (${field} IS NULL OR ${field}='' OR ${field}=$${args.push(areaId)})`
  }
  // SQL counterpart of expiryState. Dates are validated ISO calendar days, not instants.
  const validPapers = (day) => `NOT EXISTS (SELECT 1 FROM jsonb_each_text(d.expiry) e
    WHERE e.key IN ('license','vehicleLicense','permit','insurance') AND e.value < ${day})`
  const chinaDay = (now) => new Date(now + 28800000).toISOString().slice(0, 10)
  return {
    command,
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
    async retireAnnouncements(areaId) {
      await run(`UPDATE jdl.announcements SET "areaId"=NULL, retired=true WHERE "areaId"=$1 AND NOT active`, [
        areaId,
      ])
    },
    scopedPresence(scope) {
      return (bind) =>
        '_id IN (SELECT _id FROM jdl.drivers WHERE status=\'active\' AND online AND "areaId"=ANY(' +
        bind(scope) +
        '::text[]))'
    },
    async hotSpots(since, scope, cell) {
      const { rows } = await run(
        `SELECT count(*)::int AS count, sum(count(*)) OVER ()::int AS total,
        avg(pickup[0]) AS longitude,avg(pickup[1]) AS latitude,
        (array_agg("pickupAddress" ORDER BY "boardedAt" DESC,_id))[1] AS address
        FROM jdl.orders WHERE "boardedAt">=$1 AND status IN ('riding','completed')
        AND (cardinality($2::text[])=0 OR "areaId"=ANY($2::text[]))
        GROUP BY floor(pickup[0]/$3::float8+0.5),floor(pickup[1]/$3::float8+0.5)
        ORDER BY count DESC,longitude,latitude LIMIT 30`,
        [since, scope, cell],
      )
      return {
        orders: rows[0]?.total || 0,
        items: rows.map(({ count, longitude, latitude, address }) => ({
          count,
          longitude,
          latitude,
          address,
        })),
      }
    },
    find,
    point: (p) => ({ longitude: p.longitude, latitude: p.latitude }),
    count: async (name, filter) => (await find(name, filter, { count: true }))[0].total,
    // Serialises writers of one logical record that has no lockable row (an area, for example).
    async advisory(key) {
      await run('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key])
    },
    async read(name, id) {
      const lock = locked && !unlocked.has(name)
      const sql = 'SELECT * FROM ' + table(name) + ' WHERE _id=$1' + (lock ? ' FOR UPDATE' : '')
      let row = (await run(sql, [id])).rows[0]
      if (lock && !row) {
        // FOR UPDATE cannot reserve an absent phone or identity. Check again under a key lock.
        await run('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [name + ':' + id])
        row = (await run(sql, [id])).rows[0]
      }
      return decode(row)
    },
    async update(name, id, fields) {
      const params = [id]
      const set = Object.entries(fields)
        .map(([k, v]) => column(k) + '=$' + params.push(encode(k, v)))
        .join(',')
      const result = await run('UPDATE ' + table(name) + ' SET ' + set + ' WHERE _id=$1', params)
      if (!result.rowCount) throw Error('Missing row in ' + name)
    },
    set: (name, id, fields) => put(name, id, fields, true),
    // Insert under a fixed key, keeping any row already there. Needs only INSERT privilege.
    async add(name, id, fields) {
      const keys = Object.keys(fields)
      const values = [id, ...keys.map((k) => encode(k, fields[k]))]
      const sql =
        'INSERT INTO ' +
        table(name) +
        ' (_id,' +
        keys.map(column).join(',') +
        ') VALUES (' +
        values.map((_, i) => '$' + (i + 1)).join(',') +
        ') ON CONFLICT (_id) DO NOTHING'
      return (await run(sql, values)).rowCount > 0
    },
    insert: (name, fields) => put(name, randomUUID(), fields, false),
    remove: (name, id) => run('DELETE FROM ' + table(name) + ' WHERE _id=$1', [id]),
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
    async dailyCalls(midnight, now, counts = {}, scope = []) {
      // Scalar subqueries retain independent index scans and share one statement snapshot.
      const params = [midnight, now]
      const bind = (v) => '$' + params.push(v)
      const area = scope.length ? '"areaId" = ANY(' + bind(scope) + '::text[])' : ''
      const metrics = Object.entries(counts).map(([alias, [name, query]]) => {
        let filter = where(query, bind)
        if (area) {
          // Presence has no area. Match eligible drivers without multiplying order rows.
          const scopeFilter =
            name === 'driverPresence'
              ? `_id IN (SELECT _id FROM jdl.drivers WHERE ${area} AND status='active' AND online)`
              : area
          filter = '(' + filter + ') AND ' + scopeFilter
        }
        return ', (SELECT count(*)::int FROM ' + table(name) + ' WHERE ' + filter + ') AS ' + column(alias)
      })
      const result = await run(
        `SELECT count(*) FILTER (WHERE "createdAt">=$1)::int AS calls,
          count(*) FILTER (WHERE status='cancelled' AND "createdAt">=$1)::int AS cancelled,
          count("acceptedAt") FILTER (WHERE "createdAt">=$1)::int AS accepted,
          avg("acceptedAt"-"createdAt") FILTER (WHERE "createdAt">=$1)::float8 AS ms,
          count(*) FILTER (WHERE status='pending' AND "expiresAt">$2)::int AS waiting,
          min("createdAt") FILTER (WHERE status='pending' AND "expiresAt">$2) AS oldest
          ${metrics.join('\n')}
        FROM jdl.orders WHERE ("createdAt">=$1 OR status='pending') ${area ? 'AND ' + area : ''}`,
        params,
      )
      return result.rows[0]
    },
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
        AND (b."areaId" IS NULL OR d."areaId" IS NULL OR d."areaId"=b."areaId")
        AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."driverId"=d._id AND x."orderId"=b._id)
        AND ((b."assignedTo"=d._id AND b."assignedUntil">$2) OR
          ((b."assignedTo" IS NULL OR b."assignedUntil"<=$2) AND
          coalesce((SELECT nullif(a.dispatch->>'mode','') FROM jdl.areas a WHERE a._id=b."areaId"),s.dispatch->>'mode','grab')<>'assign'))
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
    // A driver holding a live offer on another call is busy until it is answered or lapses.
    async candidates(point, radius, cutoff, exclude, uid, now = Date.now(), areaId = '', orderId = '') {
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
        `SELECT d._id, d.name,d.plate, d.score, d."areaId", coalesce(d."lastTripAt", d."onlineSince", 0) AS since,
          jdl.metres(p.location, point($1,$2)) AS meters
        FROM jdl."driverPresence" p JOIN jdl.drivers d ON d._id = p._id
        WHERE p.online AND d.online AND NOT d.paused AND d.status = 'active' AND d."dispatchEnabled"
          AND d."activeOrderId" IS NULL AND p."lastSeenAt" >= $4 AND d."boundOpenid" <> $6
          AND NOT (d._id = ANY($5::text[])) AND p.status='active' AND p."activeOrderId" IS NULL
          AND ${validPapers('$9')}
          AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."orderId"=$8 AND x."driverId"=d._id)
          ${areaFilter('d', areaId, args)}
          AND NOT EXISTS (SELECT 1 FROM jdl.orders o WHERE o.status = 'pending'
            AND o."assignedTo" = d._id AND o."assignedUntil" > $7)` +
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
          "assignedTo","assignedUntil","areaId",${metres} AS meters FROM jdl.orders o WHERE status='pending' AND "expiresAt">$4
          AND "passengerOpenid"<>$5 AND ${assignedOnly ? '"assignedTo" = $6 AND "assignedUntil" > $4' : '("assignedTo" IS NULL OR "assignedTo" = $6 OR "assignedUntil" <= $4)'}
          AND NOT EXISTS (SELECT 1 FROM jdl.declines x WHERE x."orderId" = o._id AND x."driverId" = $6)`
      if (!availability) {
        args.push(uid, driverId)
        sql += areaFilter('o', areaId, args)
        // Match rulesFor even for existing bookings in a now-disabled area.
        // The separate direct lookup already requires a live assignment to this driver.
        if (!assignedOnly)
          sql += ` AND (("assignedTo"=$6 AND "assignedUntil">$4)
          OR coalesce((SELECT nullif(a.dispatch->>'mode','') FROM jdl.areas a WHERE a._id=o."areaId"),$${args.push(mode)}::text) <> 'assign')`
      }
      sql += near(key, point, args)
      sql += ' AND ' + metres + ' <= $3::double precision + 1e-7'
      if (!availability) sql += ' ORDER BY meters,"createdAt",_id LIMIT 50'
      return (await run(sql, args)).rows.map(decode)
    },
  }
}
function connect(
  url = process.env.DATABASE_URL,
  postgis = process.env.APP_ENV === 'prod' || process.env.PG_POSTGIS === 'true',
) {
  if (!url) throw Error('Missing DATABASE_URL')
  const uri = new URL(url)
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || uri.search)
    throw Error('Expected PostgreSQL URL without query parameters')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname)
  const max = Number(process.env.PG_POOL_MAX ?? 4)
  if (!Number.isSafeInteger(max) || max < 1) throw Error('Invalid PG_POOL_MAX')
  const pool = new Pool({
    connectionString: url,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    ssl: local ? false : { rejectUnauthorized: true, ca: process.env.PG_CA_PEM || undefined },
    statement_timeout: 10000,
    idle_in_transaction_session_timeout: 12000,
    types: {
      getTypeParser(oid, format) {
        if (oid === 20) return Number
        if (oid === 1016) return (s) => types.getTypeParser(oid, format)(s).map(Number)
        return types.getTypeParser(oid, format)
      },
    },
  })
  pool.on('error', (err) => console.error('PostgreSQL connection error', err.code))
  // Bound the checkout queue as well as the number of open connections.
  const queueLimit = Math.max(64, max * 8)
  let nextWarning = 0
  function admit() {
    if (pool.waitingCount < queueLimit) return
    if (Date.now() >= nextWarning) {
      nextWarning = Date.now() + 5000
      console.warn(JSON.stringify({ event: 'postgres.overloaded', max, waiting: pool.waitingCount }))
    }
    throw Object.assign(Error('PostgreSQL pool busy'), { code: 'POOL_BUSY' })
  }
  const queries = {
    async query(sql, params) {
      admit()
      return pool.query(sql, params)
    },
  }
  return {
    ...repository(queries, false, postgis),
    close: () => pool.end(),
    pool,
    async runTransaction(work, { readOnly = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        admit()
        const client = await pool.connect()
        let discard = false
        try {
          await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN')
          const tx = repository(client, !readOnly, postgis)
          const result = await work({ ...tx, readOnly })
          await client.query('COMMIT')
          return result
        } catch (err) {
          try {
            await client.query('ROLLBACK')
          } catch (rollbackError) {
            console.error(JSON.stringify({ event: 'postgres.rollback_failed', code: rollbackError.code }))
            discard = true
          }
          if (attempt >= 4 || !['40001', '40P01'].includes(err.code)) throw err
        } finally {
          client.release(discard)
        }
        await pause((10 + Math.random() * 20) * 2 ** attempt)
      }
    },
  }
}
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
module.exports = { connect, command, repository, ownedUploads }

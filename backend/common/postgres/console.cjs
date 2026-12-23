// Aggregates and scoped queries for the staff console.
const { column, table } = require('./schema.cjs')
const { where } = require('./query.cjs')

// Records of a limited staff role: those of its cities and of its key areas.
const inAreas = (ids) => `("areaId"=ANY(${ids}::text[]) OR "zoneId"=ANY(${ids}::text[]))`

module.exports = function staffConsole(run) {
  return {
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
        AND (cardinality($2::text[])=0 OR ${inAreas('$2')})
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
    async dailyCalls(midnight, now, counts = {}, scope = []) {
      // Scalar subqueries retain independent index scans and share one statement snapshot.
      const params = [midnight, now]
      const bind = (v) => '$' + params.push(v)
      const ids = scope.length ? bind(scope) : ''
      const area = ids && inAreas(ids)
      const driverArea = '"areaId"=ANY(' + ids + '::text[])'
      const metrics = Object.entries(counts).map(([alias, [name, query]]) => {
        let filter = where(query, bind)
        if (area) {
          // Presence has no area. Match eligible drivers without multiplying order rows.
          const scopeFilter =
            name === 'driverPresence'
              ? `_id IN (SELECT _id FROM jdl.drivers WHERE ${driverArea} AND status='active' AND online)`
              : name === 'drivers'
                ? driverArea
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
  }
}

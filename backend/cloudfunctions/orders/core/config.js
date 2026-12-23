// @ts-check
// Platform rules staff change in the console. Read inside the caller's transaction.
const { defaultFareRule, fareRuleInput, extraReasons } = require('../shared/fare')
const { defaultDispatch, dispatchRulesInput, mergeRules, locate } = require('../shared/areas')
const { reasons } = require('../shared/dispatch')
const { maxDictionaryItems } = require('../shared/contracts')
const { declineReasons, complaintCategories, ratingTags } = require('../shared/quality')

// Platform rules, then the city's overrides, then those of the key area inside it.
function fareRule(settings, area, zone) {
  let rule = fareRuleInput(settings?.fare) || defaultFareRule
  for (const at of [area, zone]) rule = (at?.fare && fareRuleInput({ ...rule, ...at.fare })) || rule
  return rule
}
function dispatchRules(settings, area, zone = null) {
  const base = dispatchRulesInput(settings?.dispatch) || defaultDispatch
  return mergeRules(mergeRules(base, area?.dispatch), zone?.dispatch)
}
async function areas(repo) {
  if (!repo.find) return []
  return repo.find('areas', { enabled: true }, { sort: [['_id', 'asc']], limit: null })
}
// Where a point falls and which rules apply there.
async function rulesAt(repo, settings, point) {
  const where = locate(point, await areas(repo))
  return { ...where, ...areaRules(settings, where.area, where.zone) }
}
function areaRules(settings, area, zone = null) {
  return { area, fare: fareRule(settings, area, zone), dispatch: dispatchRules(settings, area, zone) }
}
/** @param {any} repo @param {any} settings @param {{ areaId?: string, zoneId?: string }} order */
async function rulesFor(repo, settings, order) {
  const read = (id) => (id ? repo.read('areas', id) : null)
  return areaRules(settings, await read(order.areaId), await read(order.zoneId))
}
// Existing calls keep their area's overrides even when it no longer accepts new bookings.
async function offerRules(repo, settings, calls) {
  const ids = [...new Set(calls.flatMap((row) => [row.areaId, row.zoneId]).filter(Boolean))]
  const found = new Map()
  if (ids.length) {
    const rows = await repo.find(
      'areas',
      { _id: repo.command.in(ids) },
      {
        fields: ['_id', 'dispatch', 'fare'],
        limit: ids.length,
      },
    )
    for (const area of rows) found.set(area._id, area)
  }
  const rules = new Map()
  return ({ areaId, zoneId }) => {
    const key = (areaId || '') + '\n' + (zoneId || '')
    if (!rules.has(key)) rules.set(key, areaRules(settings, found.get(areaId), found.get(zoneId)))
    return rules.get(key)
  }
}
const defaults = {
  cancelReasons: reasons,
  declineReasons,
  complaintCategories,
  ratingTags,
  extraReasons,
}
// Staff can replace each list; an empty or missing list keeps the built-in one.
async function options(repo) {
  const result = { ...defaults }
  if (!repo.find) return result
  const rows = await repo.find('dictionary', {}, { limit: 50 })
  for (const row of rows)
    if (Object.hasOwn(defaults, row._id) && Array.isArray(row.items) && row.items.length)
      result[row._id] = row.items.filter((item) => typeof item === 'string').slice(0, maxDictionaryItems)
  return result
}
module.exports = { dispatchRules, rulesAt, rulesFor, offerRules, options, areas }

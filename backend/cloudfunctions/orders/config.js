// @ts-check
// Platform rules staff change in the console. Read inside the caller's transaction.
const { defaultFareRule, fareRuleInput, extraReasons } = require('./fare')
const { defaultDispatch, dispatchRulesInput, mergeRules, locate } = require('./areas')
const { reasons } = require('./dispatch')
const { maxDictionaryItems } = require('./contracts')
const { declineReasons, complaintCategories, ratingTags } = require('./quality')

function fareRule(settings, area) {
  const base = fareRuleInput(settings?.fare) || defaultFareRule
  return (area?.fare && fareRuleInput({ ...base, ...area.fare })) || base
}
function dispatchRules(settings, area) {
  const base = dispatchRulesInput(settings?.dispatch) || defaultDispatch
  return mergeRules(base, area?.dispatch)
}
async function areas(repo) {
  if (!repo.find) return []
  return repo.find('areas', { enabled: true }, { sort: [['_id', 'asc']], limit: null })
}
// Where a point falls and which rules apply there.
async function rulesAt(repo, settings, point) {
  const where = locate(point, await areas(repo))
  return { ...where, ...areaRules(settings, where.area) }
}
function areaRules(settings, area) {
  return { area, fare: fareRule(settings, area), dispatch: dispatchRules(settings, area) }
}
async function rulesFor(repo, settings, areaId) {
  return areaRules(settings, areaId ? await repo.read('areas', areaId) : null)
}
// Existing calls keep their area's overrides even when it no longer accepts new bookings.
async function offerRules(repo, settings, calls) {
  const ids = [...new Set(calls.map((row) => row.areaId).filter(Boolean))]
  const rules = new Map()
  if (ids.length) {
    const rows = await repo.find(
      'areas',
      { _id: repo.command.in(ids) },
      {
        fields: ['_id', 'dispatch', 'fare'],
        limit: ids.length,
      },
    )
    for (const area of rows) rules.set(area._id, areaRules(settings, area))
  }
  const fallback = areaRules(settings, null)
  return (id) => rules.get(id) || fallback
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

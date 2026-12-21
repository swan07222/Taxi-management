// @ts-check
// Platform rules staff change in the console. Read inside the caller's transaction.
const { defaultFareRule, fareRuleInput, extraReasons } = require('./fare')
const { defaultDispatch, dispatchRulesInput, mergeRules, locate } = require('./areas')
const { reasons } = require('./dispatch')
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
  return repo.find('areas', { enabled: true }, { limit: 200 })
}
// Where a point falls and which rules apply there.
async function rulesAt(repo, settings, point) {
  const where = locate(point, await areas(repo))
  return {
    ...where,
    fare: fareRule(settings, where.area),
    dispatch: dispatchRules(settings, where.area),
  }
}
async function rulesFor(repo, settings, areaId) {
  const area = areaId ? await repo.read('areas', areaId) : null
  return { area, fare: fareRule(settings, area), dispatch: dispatchRules(settings, area) }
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
      result[row._id] = row.items.filter((item) => typeof item === 'string').slice(0, 20)
  return result
}
module.exports = { fareRule, dispatchRules, rulesAt, rulesFor, options, areas }

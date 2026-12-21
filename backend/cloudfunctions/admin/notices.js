// @ts-check
// Messages to applicants after staff review their application (审核结果). Sent after the
// change commits; a failure (no subscription, template not set) never undoes the review.
let cloud
let sender = async (message) => {
  if (!cloud) {
    cloud = require('wx-server-sdk')
    cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
  }
  await cloud.openapi.subscribeMessage.send(message)
}
/**
 * DRIVER_REVIEW_TEMPLATE_FIELDS maps template keys to result or reason,
 * e.g. {"phrase1":"result","thing2":"reason"}.
 * @param {string} openid @param {boolean} approved @param {string} reason
 */
async function reviewed(openid, approved, reason) {
  const templateId = process.env.DRIVER_REVIEW_TEMPLATE_ID
  if (!templateId || !openid) return
  const values = { result: approved ? '已通过' : '未通过', reason: (reason || '可以开始接单').slice(0, 20) }
  const fields = JSON.parse(process.env.DRIVER_REVIEW_TEMPLATE_FIELDS || '{}')
  const data = {}
  for (const [key, field] of Object.entries(fields))
    if (Object.hasOwn(values, field)) data[key] = { value: values[field] }
  if (!Object.keys(data).length) return
  try {
    await sender({ touser: openid, templateId, page: 'pages/driver/index', data })
  } catch (error) {
    console.error(JSON.stringify({ event: 'review.notice.failed', code: error?.errCode || error?.code }))
  }
}
/** For tests. */
function setSender(fn) {
  sender = fn
}
module.exports = { reviewed, setSender }

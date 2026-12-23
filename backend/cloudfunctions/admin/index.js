const { connect } = require('./shared/postgres/index.cjs')
const { handleAdmin } = require('./service')
const { callRecord } = require('./platform/callback')

/** Messages for the unique indexes a staff write can run into. */
const duplicates = {
  registered_plate: '该车牌已绑定其他司机，请核实',
  drivers_phone_key: '该手机号已绑定其他司机，请核实',
  admins_username_key: '该用户名已被使用',
  one_appeal: '该工单已有申诉',
}
let database
exports.main = async (event) => {
  // Server-to-server callback from the masked-number provider; no browser origin involved.
  if (typeof event?.path === 'string' && event.path.endsWith('/call-record') && event.httpMethod === 'POST') {
    let input
    try {
      const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
      input = JSON.parse(raw || '{}')
    } catch {
      return { isBase64Encoded: false, statusCode: 400, headers: {}, body: '{"message":"invalid"}' }
    }
    try {
      const result = await callRecord((database ||= connect()), event.headers || {}, input)
      return {
        isBase64Encoded: false,
        statusCode: result.status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        body: JSON.stringify(result.body),
      }
    } catch (error) {
      // Our own failure, not a bad request: a provider may send a 5xx again but gives up on a 4xx.
      console.error(
        JSON.stringify({ event: 'callrecord.failed', reason: error.code || error.errCode || error.name }),
      )
      return { isBase64Encoded: false, statusCode: 503, headers: {}, body: '{"message":"unavailable"}' }
    }
  }
  const origin = process.env.ADMIN_ORIGIN
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  }
  const respond = (statusCode, body) => ({
    isBase64Encoded: false,
    statusCode,
    headers,
    body: JSON.stringify(body),
  })
  const incoming = event?.headers || {}
  if (
    !origin ||
    origin === '*' ||
    origin === 'null' ||
    (process.env.APP_ENV === 'prod' && !origin.startsWith('https://')) ||
    (incoming.origin || incoming.Origin) !== origin
  )
    return respond(403, { message: '请检查管理端访问地址' })
  Object.assign(headers, {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  })
  if (event.httpMethod === 'OPTIONS') return respond(200, {})
  if (event.httpMethod !== 'POST') return respond(405, { message: '请求方式无效' })
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
    const input = typeof raw === 'string' ? JSON.parse(raw) : raw
    const data = await handleAdmin(
      (database ||= connect()),
      incoming.authorization || incoming.Authorization,
      input,
    )
    return respond(200, { data })
  } catch (error) {
    // A unique index refused the write: name what clashed instead of always blaming the plate.
    const duplicate =
      error.code === '23505' ? duplicates[error.constraint] || '记录已存在或已变化，请刷新后重试' : ''
    if (!error.safe)
      console.error(
        JSON.stringify({
          event: 'admin.failed',
          reason: error.code || error.errCode || error.name,
        }),
      )
    return respond(error.status || 400, {
      message: error.safe ? error.message : duplicate || '操作失败，请检查输入或稍后重试',
    })
  }
}

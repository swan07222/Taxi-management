const cloud = require('wx-server-sdk')
const { handleAdmin } = require('./service')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
exports.main = async (event) => {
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
  const incoming = event.headers || {}
  if (!origin || origin === '*' || (incoming.origin || incoming.Origin) !== origin)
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
      cloud.database({ throwOnNotFound: false }),
      incoming.authorization || incoming.Authorization,
      input,
    )
    return respond(200, { data })
  } catch (error) {
    const duplicate = String(error.message).includes('E11000')
    if (!error.safe) console.error('Admin operation failed', error.errCode || error.name)
    return respond(error.status || 400, {
      message: error.safe
        ? error.message
        : duplicate
          ? '手机号已存在'
          : '操作失败，请检查输入或稍后重试',
    })
  }
}

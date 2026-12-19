// @ts-check
// Business errors carry a stable code (see ErrorCode in miniprogram/services/dispatch.ts).
/**
 * @param {unknown} test
 * @param {string} [message]
 * @param {import('../../miniprogram/services/dispatch').ErrorCode} [code]
 * @returns {asserts test}
 */
function check(test, message = '无权执行该操作', code = 'FORBIDDEN') {
  if (!test) throw Object.assign(Error(message), { business: true, code })
}
module.exports = { check }

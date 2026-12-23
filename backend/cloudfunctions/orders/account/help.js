// @ts-check
// 帮助与客服: the FAQ and hotline staff maintain, with built-in answers until they do.
const { defaultHotline } = require('../shared/contracts')
const { member } = require('./account')

const defaultFaq = [
  { q: '怎样提高服务分？', a: '按时到达、礼貌服务、减少本人原因取消。评分和投诉处理结果都会影响服务分。' },
  {
    q: '收到指派订单不方便接怎么办？',
    a: '在倒计时内点「拒单」并选择原因，订单会转给其他司机。不回应会计为未应答。',
  },
  { q: '乘客对行程有异议怎么办？', a: '乘客可在行程记录中投诉，客服核实后处理。' },
  {
    q: '证照快到期了怎么办？',
    a: '在「司机资料」上传新证照并填写有效期，审核通过后生效。证照过期后不能接单。',
  },
  {
    q: '遇到紧急情况怎么办？',
    a: '点「紧急求助」可选择通知平台并拨打 110，或仅通知平台。确认后立即发送求助，获取定位后会尝试补充位置。',
  },
]
async function help(db, uid) {
  await member(db, uid)
  const settings = await db.read('settings', 'default')
  const faq = Array.isArray(settings?.faq) && settings.faq.length ? settings.faq : defaultFaq
  return { faq, hotline: settings?.hotline || defaultHotline }
}
module.exports = { help }

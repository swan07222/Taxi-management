import type { Area, Row } from './api'
export type Section = Area | 'applications' | 'dispatch'
export const sections: Record<Section, string> = {
  dashboard: '运营概况',
  dispatch: '实时调度',
  applications: '司机审核',
  drivers: '司机管理',
  passengers: '乘客管理',
  orders: '叫车订单',
  feedback: '意见反馈',
  settings: '平台设置',
  logs: '操作日志',
}
export const columns: Partial<Record<Section, Record<string, string>>> = {
  applications: {
    createdAt: '提交时间',
    name: '姓名',
    phone: '手机号',
    plate: '车牌',
    vehicleModel: '车型',
  },
  drivers: {
    name: '司机',
    phone: '手机号',
    plate: '车牌',
    vehicleModel: '车型',
    online: '在线状态',
    status: '账号状态',
  },
  passengers: { phone: '手机号', status: '账号状态', createdAt: '注册时间' },
  orders: {
    createdAt: '叫车时间',
    passengerPhone: '乘客手机',
    pickupAddress: '上车点',
    destinationAddress: '目的地',
    driverId: '司机编号',
    status: '状态',
  },
  feedback: { createdAt: '提交时间', content: '意见内容', handled: '处理状态' },
  logs: { createdAt: '操作时间', adminId: '管理员编号', action: '操作', target: '对象', detail: '说明' },
}
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  timeStyle: 'medium',
  hour12: false,
})
// Reuse the formatter across table cells and up to 10,000 exported orders.
const calendar = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hour12: false,
})
export const beijingTime = (ms: number) => clock.format(ms)

export const details = {
  _id: '订单编号',
  ...columns.orders,
  driver: '接单司机',
  expiresAt: '接单截止',
  acceptedAt: '接单时间',
  arrivedAt: '到达时间',
  completedAt: '上车时间',
  expiredAt: '过期时间',
  cancelledAt: '取消时间',
  cancelBy: '取消方',
  reason: '取消原因',
}
export const statuses = {
  pending: '等待接单',
  accepted: '已接单',
  arrived: '已到达',
  completed: '已完成',
  cancelled: '已取消',
  expired: '已过期',
}
const labels: Record<string, string> = {
  ...statuses,
  admin: '平台',
  resolvePickup: '处理超时接驾',
  driver: '司机',
  passenger: '乘客',
  active: '正常',
  disabled: '停用',
  blocked: '封禁',
  login: '登录',
  saveDriver: '更新司机',
  reviewDriver: '审核司机',
  rejected: '未通过',
  deleted: '已注销',
  deleteAccount: '注销账号',
  saveSettings: '保存设置',
  orderDetail: '查看订单详情',
  exportOrders: '导出订单',
  driverStatus: '司机状态变更',
  passengerStatus: '乘客状态变更',
  handleFeedback: '处理反馈',
}
// Driver records reuse the word "pending" for an application awaiting review.
const driverLabels: Record<string, string> = { pending: '待审核' }
export function display(row: Row, key: string, area = '') {
  const v = row[key]
  if (area === 'drivers' && key === 'status' && driverLabels[String(v)]) return driverLabels[String(v)]
  if (typeof v === 'boolean') return key === 'online' ? (v ? '在线' : '离线') : v ? '已处理' : '待处理'
  if (v == null || v === '') return '—'
  if (key.endsWith('At')) {
    const date = new Date(Number(v))
    return Number.isFinite(date.getTime()) ? calendar.format(date) : date.toString()
  }
  if (['action', 'status', 'cancelBy'].includes(key)) return labels[String(v)] || String(v)
  return String(v)
}

import type { Row } from './api'
export type Section =
  | 'dashboard'
  | 'dispatch'
  | 'applications'
  | 'drivers'
  | 'passengers'
  | 'orders'
  | 'tickets'
  | 'alerts'
  | 'feedback'
  | 'rules'
  | 'areas'
  | 'announcements'
  | 'settings'
  | 'staff'
  | 'system'
  | 'logs'
export const sections: Record<Section, string> = {
  dashboard: '运营概况',
  dispatch: '实时调度',
  applications: '司机审核',
  drivers: '司机管理',
  passengers: '乘客管理',
  orders: '叫车订单',
  tickets: '工单处理',
  alerts: '异常提醒',
  feedback: '意见反馈',
  rules: '派单规则',
  areas: '区域与地图',
  announcements: '公告与动态',
  settings: '平台设置',
  staff: '账号与角色',
  system: '系统设置',
  logs: '操作日志',
}
// Sections a role can be given, with the two that are not menus.
export const permissionLabels: Record<string, string> = {
  ...sections,
  export: '导出订单',
  sensitive: '查看轨迹、通话与录音',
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
    seats: '核载',
    papers: '证照提醒',
    score: '服务分',
    online: '在线状态',
    status: '账号状态',
  },
  passengers: {
    phone: '手机号',
    nickname: '称呼',
    orders: '叫车次数',
    completion: '完成率',
    complaints: '被投诉成立',
    status: '账号状态',
    createdAt: '注册时间',
  },
  orders: {
    createdAt: '叫车时间',
    passengerPhone: '乘客手机',
    pickupAddress: '上车点',
    destinationAddress: '目的地',
    driverId: '司机编号',
    fare: '车费',
    status: '状态',
  },
  tickets: {
    createdAt: '创建时间',
    kind: '类型',
    fromRole: '来源',
    category: '分类',
    content: '内容',
    status: '状态',
  },
  alerts: { createdAt: '时间', kind: '类型', detail: '说明', orderId: '订单', handled: '处理状态' },
  feedback: { createdAt: '提交时间', content: '意见内容', handled: '处理状态' },
  logs: { createdAt: '操作时间', adminId: '管理员编号', action: '操作', target: '对象', detail: '说明' },
}
// Columns staff can pick when exporting orders.
export const exportColumns: Record<string, string> = {
  _id: '订单编号',
  ...columns.orders,
  areaId: '区域',
  acceptedAt: '接单时间',
  boardedAt: '上车时间',
  meters: '里程（米）',
  fault: '取消责任',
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
  boardedAt: '上车时间',
  completedAt: '完成时间',
  expiredAt: '过期时间',
  cancelledAt: '取消时间',
  cancelBy: '取消方',
  reason: '取消原因',
}
export const statuses = {
  pending: '等待接单',
  accepted: '已接单',
  arrived: '已到达',
  riding: '行程中',
  completed: '已完成',
  cancelled: '已取消',
  expired: '已过期',
}
const labels: Record<string, string> = {
  ...statuses,
  admin: '平台',
  resolvePickup: '处理超时接驾',
  assignOrder: '指派订单',
  extendOrder: '延长等待',
  requeueOrder: '改派订单',
  sosContact: '查看紧急联系方式',
  driver: '司机',
  passenger: '乘客',
  active: '正常',
  disabled: '停用',
  blocked: '封禁',
  login: '登录',
  logout: '退出登录',
  saveDriver: '更新司机',
  reviewDriver: '审核司机',
  driverDetail: '查看司机证照',
  applicantDetail: '查看申请资料',
  reviewChange: '审核资料变更',
  rejected: '未通过',
  deleted: '已注销',
  deleting: '注销中',
  erase_pending: '注销中',
  deleteAccount: '注销账号',
  saveSettings: '保存设置',
  orderDetail: '查看订单详情',
  exportOrders: '导出订单',
  driverStatus: '司机状态变更',
  passengerStatus: '乘客状态变更',
  handleFeedback: '处理反馈',
  banned: '封禁',
  driverRules: '派单设置',
  banDriver: '封禁司机',
  faceCheck: '人脸核验',
  flagPassenger: '标记乘客',
  passengerDetail: '查看乘客',
  judgeFault: '判定取消责任',
  closeTrip: '结束超时行程',
  handleAlert: '处理提醒',
  ticketDetail: '查看工单',
  saveTicket: '新建工单',
  assignTicket: '分派工单',
  resolveTicket: '处理工单',
  closeTicket: '关闭工单',
  saveRules: '保存派单与计价',
  saveArea: '保存区域',
  removeArea: '删除区域',
  saveSpot: '保存地点',
  removeSpot: '删除地点',
  saveAnnouncement: '公告',
  saveFeedPost: '动态',
  saveDictionary: '数据字典',
  saveVersion: '发布版本',
  requestJob: '备份恢复',
  saveBlacklist: '加入黑名单',
  removeBlacklist: '移出黑名单',
  saveStaff: '账号',
  resetPassword: '重置密码',
  saveRole: '保存角色',
  removeRole: '删除角色',
  changePassword: '修改密码',
  // Tickets, alerts and responsibility.
  complaint: '投诉',
  appeal: '申诉',
  dispute: '纠纷',
  fare: '费用异议',
  feedback: '意见反馈',
  open: '待分派',
  assigned: '处理中',
  resolved: '已处理',
  closed: '已关闭',
  staff: '客服',
  platform: '平台责任',
  none: '无责',
  detour: '绕路',
  longStop: '长时间停留',
  fatigue: '疲劳驾驶',
  frequentCancel: '频繁取消',
  fareChange: '费用调整',
  sos: '紧急求助',
  silent: '定位中断',
}
const faultLabels: Record<string, string> = {
  driver: '司机责任',
  passenger: '乘客责任',
  platform: '平台责任',
  none: '无责',
}
export const faults = faultLabels
// Driver records reuse the word "pending" for an application awaiting review.
const driverLabels: Record<string, string> = { pending: '待审核' }
export function display(row: Row, key: string, area = '') {
  const v = row[key]
  if (area === 'drivers' && key === 'status' && driverLabels[String(v)]) return driverLabels[String(v)]
  if (typeof v === 'boolean') {
    if (key === 'online') return v ? '在线' : '离线'
    if (key === 'ok') return v ? '成功' : '失败'
    if (key === 'flagged') return v ? '已标记' : ''
    return v ? '已处理' : '待处理'
  }
  if (v == null || v === '') return '—'
  if (key === 'fare' && typeof v === 'number') return (v / 100).toFixed(2) + ' 元'
  if (key === 'fault') return faultLabels[String(v)] || String(v)
  if (key.endsWith('At')) {
    const date = new Date(Number(v))
    return Number.isFinite(date.getTime()) ? calendar.format(date) : date.toString()
  }
  if (['action', 'status', 'cancelBy', 'kind', 'fromRole'].includes(key))
    return labels[String(v)] || String(v)
  return String(v)
}

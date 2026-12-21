export function vehicle(name: unknown, plate: unknown, model: unknown) {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const fields = {
    name: text(name),
    plate: text(plate).toUpperCase().replace(/\s/g, ''),
    vehicleModel: text(model),
  }
  if (fields.name.length < 2 || fields.name.length > 30)
    return { field: 'name' as const, error: '请填写真实姓名' }
  if (!/^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/.test(fields.plate))
    return { field: 'plate' as const, error: '请填写正确的车牌号，如 吉H12345' }
  if (fields.vehicleModel.length < 2 || fields.vehicleModel.length > 50)
    return { field: 'model' as const, error: '请填写车型，如 大众捷达' }
  return { fields }
}
// Upper case without spaces, as stored on driver records and the blacklist. '' when invalid.
export function normalizePlate(plate: unknown) {
  const p = typeof plate === 'string' ? plate.trim().toUpperCase().replace(/\s/g, '') : ''
  return /^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/.test(p) ? p : ''
}

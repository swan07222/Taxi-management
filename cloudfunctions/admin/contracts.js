"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reviewAfter = exports.leaseMs = void 0;
exports.dayStart = dayStart;
exports.overdue = overdue;
exports.vehicle = vehicle;
exports.knownAction = knownAction;
exports.validCommand = validCommand;
// Business days use China Standard Time, independent of the server time zone.
function dayStart(now) {
    return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;
}
exports.leaseMs = 60000;
exports.reviewAfter = 30 * 60000;
function overdue(row, now) {
    const since = row.status === 'arrived' ? row.arrivedAt : row.status === 'accepted' ? row.acceptedAt : undefined;
    return typeof since === 'number' && Number.isFinite(since) && since <= now - exports.reviewAfter;
}
function vehicle(name, plate, model) {
    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    const fields = {
        name: text(name),
        plate: text(plate).toUpperCase().replace(/\s/g, ''),
        vehicleModel: text(model),
    };
    if (fields.name.length < 2 || fields.name.length > 30)
        return { error: '请填写真实姓名' };
    if (!/^[\u4e00-\u9fa5][A-Z][A-Z0-9·]{5,7}$/.test(fields.plate))
        return { error: '请填写正确的车牌号，如 吉H12345' };
    if (fields.vehicleModel.length < 2 || fields.vehicleModel.length > 50)
        return { error: '请填写车型，如 大众捷达' };
    return { fields };
}
const hasId = (v) => typeof v.id === 'string' && v.id.length > 0 && v.id.length <= 100;
const hasLocation = (v) => !!v.location && typeof v.location === 'object';
const consent = (v) => v.agreed === true && typeof v.termsVersion === 'string';
const actions = {
    login: () => true,
    deleteAccount: () => true,
    acceptTerms: consent,
    sendCode: (v) => consent(v) && typeof v.phone === 'string',
    bindPhone: (v) => consent(v) && typeof v.phone === 'string' && typeof v.code === 'string',
    apply: (v) => typeof v.name === 'string' && typeof v.plate === 'string' && typeof v.model === 'string',
    availability: hasLocation,
    nearby: hasLocation,
    report: hasLocation,
    reverse: hasLocation,
    duty: (v) => typeof v.online === 'boolean' && (!v.online || hasLocation(v)),
    create: (v) => typeof v.requestId === 'string' &&
        !!v.pickup &&
        (v.subscribed === undefined || typeof v.subscribed === 'boolean'),
    get: hasId,
    accept: (v) => hasId(v) && hasLocation(v),
    arrive: hasId,
    complete: hasId,
    cancel: hasId,
    history: (v) => v.before === undefined || (!!v.before && typeof v.before === 'object'),
    driverAlert: () => true,
    feedback: (v) => typeof v.content === 'string',
};
function knownAction(action) {
    return typeof action === 'string' && Object.hasOwn(actions, action);
}
function validCommand(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return false;
    const v = input;
    return knownAction(v.action) && actions[v.action](v);
}

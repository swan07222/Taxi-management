"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.reasons = exports.labels = void 0;
exports.fail = fail;
exports.validPhone = validPhone;
exports.cell = cell;
exports.cellsAround = cellsAround;
exports.distance = distance;
exports.validPlace = validPlace;
exports.newOrder = newOrder;
exports.active = active;
exports.dispatchRadius = dispatchRadius;
exports.eligible = eligible;
exports.change = change;
exports.labels = {
    pending: '等待接单',
    accepted: '司机已接单',
    arrived: '司机已到达',
    completed: '已上车',
    cancelled: '已取消',
    expired: '无人接单',
};
exports.reasons = ['车辆故障', '无法联系乘客', '乘客要求取消', '道路无法通行'];
function fail(message, code = 'FORBIDDEN') {
    throw Object.assign(Error(message), { code, business: true });
}
// A Chinese mobile number (11 digits from 1), or the shared test number. The server decides
// whether the test number is enabled; its fixed SMS code is 123456.
const TEST_PHONE = '1234567890';
function validPhone(phone) {
    return /^1\d{10}$/.test(phone) || phone === TEST_PHONE;
}
// Precision five cells span 360/8192 degrees along both axes.
const base32 = '0123456789bcdefghjkmnpqrstuvwxyz';
const cellPrecision = 5;
function cell(p, precision = cellPrecision) {
    let lat = [-90, 90], lng = [-180, 180], hash = '', bits = 0, value = 0, even = true;
    while (hash.length < precision) {
        const range = even ? lng : lat;
        const v = even ? p.longitude : p.latitude;
        const mid = (range[0] + range[1]) / 2;
        value = value * 2 + (v >= mid ? 1 : 0);
        if (v >= mid)
            range[0] = mid;
        else
            range[1] = mid;
        even = !even;
        if (++bits === 5) {
            hash += base32[value];
            bits = 0;
            value = 0;
        }
    }
    return hash;
}
// Every cell that a circle of `radius` metres around p can touch.
function cellsAround(p, radius) {
    // Bound the same spherical distance used for acceptance, including calls across a cell edge.
    const dLat = (radius / 6371000) * (180 / Math.PI);
    const edge = Math.min(89.99, Math.abs(p.latitude) + dLat);
    const dLng = dLat / Math.cos((edge * Math.PI) / 180);
    const step = 360 / 8192;
    const first = Math.floor((p.longitude - dLng) / step);
    const last = Math.floor((p.longitude + dLng) / step);
    // Outside the operating latitudes fall back to polling instead of unbounded subscriptions.
    if (last - first > 9)
        return [];
    const cells = new Set();
    for (let x = first; x <= last; x++) {
        const longitude = (((x + 0.5) * step + 540) % 360) - 180;
        for (let y = Math.floor((p.latitude - dLat) / step); y <= Math.floor((p.latitude + dLat) / step); y++)
            cells.add(cell({ latitude: (y + 0.5) * step, longitude }));
    }
    return [...cells].sort();
}
function distance(a, b) {
    const r = Math.PI / 180;
    const h = Math.sin(((a.latitude - b.latitude) * r) / 2) ** 2 +
        Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((a.longitude - b.longitude) * r) / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
function validPlace(p) {
    return (p &&
        typeof p.name === 'string' &&
        p.name.trim().length > 0 &&
        p.name.length <= 120 &&
        Number.isFinite(p.latitude) &&
        Math.abs(p.latitude) <= 90 &&
        Number.isFinite(p.longitude) &&
        Math.abs(p.longitude) <= 180);
}
function newOrder(id, passenger, pickup, destination, now, seconds) {
    if (!validPlace(pickup) || (destination !== null && !validPlace(destination)))
        fail('请选择有效的地点', 'INVALID');
    return {
        id,
        passenger,
        pickup,
        destination,
        createdAt: now,
        expiresAt: now + seconds * 1000,
        status: 'pending',
        driverId: '',
    };
}
function active(order) {
    return ['pending', 'accepted', 'arrived'].includes(order.status);
}
function dispatchRadius(metres) {
    return Number.isFinite(metres) && metres > 0 ? Math.min(2500, metres) : 0;
}
function eligible(driver, pickup, radius) {
    const limit = dispatchRadius(radius);
    return (driver.enabled &&
        driver.online &&
        !driver.activeId &&
        limit > 0 &&
        distance(driver.place, pickup) <= limit + 1e-7);
}
// Call with the order and account reservations locked in the same transaction.
function change(o, event, actor, driver, now, radius, reason = '') {
    const owner = actor === o.passenger;
    const sameDriver = !!driver && !!o.driverId && driver.id === o.driverId && !owner;
    const assigned = sameDriver && driver.activeId === o.id;
    if (o.status === 'pending' && o.expiresAt <= now)
        return { ...o, status: 'expired', expiredAt: now };
    switch (event) {
        case 'accept':
            if (assigned && active(o))
                return o;
            if (o.status !== 'pending')
                fail('已被其他司机接单或订单已结束', 'ORDER_TAKEN');
            if (!driver || owner || !eligible(driver, o.pickup, radius))
                fail('当前无法接单，请检查接单状态和距离', 'OUT_OF_RANGE');
            return { ...o, status: 'accepted', driverId: driver.id, acceptedAt: now };
        case 'arrive':
            if (assigned && o.status === 'arrived')
                return o;
            if (assigned && o.status === 'accepted')
                return { ...o, status: 'arrived', arrivedAt: now };
            break;
        case 'complete':
            if (sameDriver && o.status === 'completed')
                return o;
            if (assigned && (o.status === 'accepted' || o.status === 'arrived'))
                return { ...o, status: 'completed', completedAt: now };
            break;
        case 'cancel':
            if (o.status === 'cancelled' &&
                ((owner && o.cancelBy === 'passenger') ||
                    (sameDriver && o.cancelBy === 'driver' && reason === o.reason)))
                return o;
            if (active(o) && (owner || assigned)) {
                if (!owner && !exports.reasons.includes(reason))
                    fail('请选择取消原因', 'INVALID');
                return {
                    ...o,
                    status: 'cancelled',
                    cancelBy: owner ? 'passenger' : 'driver',
                    reason: owner ? '乘客取消' : reason,
                    cancelledAt: now,
                };
            }
            break;
    }
    return fail('订单状态已变化，请刷新', 'STATE_CHANGED');
}

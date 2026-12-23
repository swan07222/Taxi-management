import {
  load,
  save,
  places,
  radius,
  offers,
  call,
  act,
  today,
  reset,
  demoProfile,
  demoPhone,
  demoListLimit,
} from './demo'
import { expiryState, photosInput, expiryInput, tagsInput, seatsInput } from '../shared/domain/documents'
import { vehicle } from '../shared/domain/vehicle'
import { active, eligible, distance, validPhone, fail, Role } from '../shared/domain/dispatch'
import type { Detail, Operations, Request } from '../shared/contracts/orders'
import {
  computeFare,
  defaultFareRule,
  estimate,
  roadFactor,
  citySpeed,
  adjustmentInput,
  maxExtraTotal,
  driverExtras,
} from '../shared/domain/fare'
import type { Order, Place } from '../shared/domain/dispatch'
import {
  ratingInput,
  scoreRules,
  complaintCategories,
  declineReasons,
  freeCancelWindow,
  contactWindow,
} from '../shared/domain/quality'
type State = ReturnType<typeof load>
// The demo meters a trip from the straight line between the two places and the time on the clock.
function metered(s: State, o: Order): Detail['trip'] | undefined {
  if (!o.boardedAt) return undefined
  const end = o.completedAt || Date.now()
  const seconds = Math.max(0, (end - o.boardedAt) / 1000)
  const straight = o.destination ? distance(o.pickup, o.destination) * roadFactor : 0
  // Before the end the car has covered the share of the route the elapsed time allows.
  const meters = o.completedAt
    ? straight || seconds * citySpeed
    : Math.min(straight || Infinity, seconds * citySpeed)
  const waitSeconds = o.arrivedAt ? Math.max(0, (o.boardedAt - o.arrivedAt) / 1000) : 0
  const fare = computeFare(
    defaultFareRule,
    { meters, seconds, waitSeconds, startedAt: o.boardedAt },
    s.extras?.[o.id] || [],
  )
  return { meters: fare.meters, seconds: fare.seconds, waitSeconds: fare.waitSeconds, fare }
}
function estimateOf(o: Order) {
  if (!o.destination) return undefined
  const fare = estimate(defaultFareRule, distance(o.pickup, o.destination), Date.now())
  return { meters: fare.meters, fare: fare.total }
}
type Command = { [K in keyof Operations]: { action: K } & Operations[K][0] }[keyof Operations]
function execute(input: Command): unknown {
  const s = load(),
    d = s.driver,
    latest = s.orders[0]
  switch (input.action) {
    case 'login': {
      const fares = s.orders
        .filter((o) => o.completedAt && new Date(o.completedAt).toDateString() === new Date().toDateString())
        .map((o) => metered(s, o)?.fare)
      return {
        uid: 'local',
        nickname: s.nickname ?? '张女士',
        phone: s.verified ? demoPhone : '',
        verified: s.verified,
        application: s.application ? { status: s.application, reason: '' } : null,
        blocked: false,
        driver: {
          ...d,
          paused: d.online && !!s.paused,
          count: today(s),
          dailyFare: fares.reduce((n, f) => n + (f?.total || 0), 0),
          dailyMeters: fares.reduce((n, f) => n + (f?.meters || 0), 0),
          papers: expiryState(demoProfile(s).expiry, Date.now()),
        },
        driverOrder: d.activeId,
        passengerOrder: latest && active(latest) ? latest.id : '',
        radius,
        announcement: '',
        city: '',
      }
    }
    case 'get': {
      const order = s.orders.find((o) => o.id === input.id)
      if (!order) fail('未找到订单', 'INVALID')
      const rider = s.role === 'passenger'
      return {
        ...order,
        ...(rider && order.status === 'accepted' && order.acceptedAt
          ? { freeCancelUntil: order.acceptedAt + freeCancelWindow }
          : {}),
        ...(rider && order.status === 'pending' && s.redispatched?.[order.id] ? { redispatched: true } : {}),
        ...(rider && order.status === 'completed' && order.completedAt
          ? { contactUntil: order.completedAt + contactWindow }
          : {}),
        driver: order.driverId ? { ...d, location: d.place, rating: 4.9 } : undefined,
        phone: demoPhone,
        nickname: s.nickname ?? '张女士',
        note: s.notes?.[order.id] || '',
        estimate: estimateOf(order),
        trip: metered(s, order),
        rated: !!s.ratings?.some((r) => r.orderId === order.id),
        complained: !!s.tickets?.some((t) => t.orderId === order.id),
        ...(rider && order.status === 'completed' && order.driverId
          ? { blockable: true, blocked: !!s.blockedAt }
          : {}),
      }
    }
    case 'availability':
      beside(input.location)
      // A resting driver is off the nearby list, the same as on the server.
      return { available: !s.paused && eligible(load().driver, input.location, radius) ? 1 : 0 }
    case 'reverse': {
      const nearest = [...places].sort((a, b) => distance(a, input.location) - distance(b, input.location))[0]
      // Outside the small fixture set, ask for a named stop instead of inventing an address.
      if (distance(nearest, input.location) <= 35) return { address: nearest.name }
      return { address: here && distance(here, input.location) <= 35 ? here.name : '' }
    }
    case 'sendCode':
      if (!validPhone(input.phone)) fail('请输入正确的手机号', 'INVALID')
      return { resendAfter: 60 }
    case 'acceptTerms':
      return {}
    case 'bindPhone':
      if (!validPhone(input.phone)) fail('请输入正确的手机号', 'INVALID')
      if (input.code !== '123456') fail('验证码不正确', 'CODE_INVALID')
      save({ ...s, verified: true })
      return { phone: demoPhone }
    case 'apply': {
      const papers = photosInput(input.photos, [], true)
      if (!papers.photos) fail(papers.error, 'INVALID')
      const dates = expiryInput(input.expiry, [], Date.now())
      if (!dates.expiry) fail(dates.error, 'INVALID')
      const checked = vehicle(input.name, input.plate, input.model)
      if (!checked.fields) fail(checked.error, 'INVALID')
      if (input.areaId) fail('请选择服务区域', 'INVALID')
      save({
        ...s,
        application: 'pending',
        applied: { ...input, photos: papers.photos, expiry: dates.expiry },
      })
      return { status: 'pending' }
    }
    case 'application': {
      // The demo has no service areas and no staff, so an application only waits.
      const a = s.applied
      return {
        status: s.application || 'none',
        name: a?.name || '',
        plate: a?.plate || '',
        model: a?.model || '',
        seats: a?.seats || 5,
        photos: a?.photos || {},
        expiry: a?.expiry || {},
        reason: '',
        areaId: '',
        areas: [],
      }
    }
    case 'profile': {
      const p = demoProfile(s)
      return {
        name: d.name,
        phone: demoPhone,
        plate: d.plate,
        model: d.model,
        ...p,
        papers: expiryState(p.expiry, Date.now()),
        changeReason: '',
      }
    }
    case 'updateProfile': {
      const p = demoProfile(s)
      if (input.tags !== undefined) {
        const tags = tagsInput(input.tags)
        if (!tags) fail('最多选择 3 个服务标签', 'INVALID')
        p.tags = tags
      }
      if (input.avatar !== undefined) p.avatar = input.avatar
      save({ ...s, profile: p })
      return {}
    }
    case 'requestChange': {
      // The demo has no staff, so a change request simply waits.
      const p = demoProfile(s)
      const checked = vehicle(d.name, input.plate ?? d.plate, input.model ?? d.model)
      if (!checked.fields) fail(checked.error, 'INVALID')
      if (input.seats !== undefined && !seatsInput(input.seats))
        fail('请填写核载人数（1 至 9 人）', 'INVALID')
      const dates = expiryInput(input.expiry || {}, [], Date.now())
      if (!dates.expiry) fail(dates.error, 'INVALID')
      const pics = photosInput(input.photos || {}, [], true)
      if (!pics.photos) fail(pics.error, 'INVALID')
      // Like the server: a request must change at least one field.
      const changed =
        checked.fields!.plate !== d.plate ||
        checked.fields!.vehicleModel !== d.model ||
        (input.seats !== undefined && input.seats !== p.seats) ||
        Object.keys(pics.photos).length > 0 ||
        Object.keys(dates.expiry).length > 0
      if (!changed) fail('资料没有变化', 'INVALID')
      p.pending = {
        plate: input.plate || '',
        model: input.model || '',
        seats: input.seats || 0,
        photos: Object.keys(pics.photos) as typeof p.photos,
        expiry: dates.expiry,
        submittedAt: Date.now(),
      }
      save({ ...s, profile: p })
      return { status: 'pending' }
    }
    case 'duty':
      // Going off duty would strand the passenger of the current trip.
      if (!input.online && d.activeId) fail('请先完成当前订单', 'ACTIVE_ORDER')
      s.driver.online = input.online
      s.paused = false
      save(s)
      return {}
    case 'pause':
      if (!d.online) fail('请先开始接单', 'STATE_CHANGED')
      if (d.activeId) fail('请先完成当前订单', 'ACTIVE_ORDER')
      save({ ...s, paused: input.paused })
      return { paused: input.paused }
    case 'report':
      located(input.location, true)
      return {}
    case 'nearby':
      return offers(s).map((o) => ({
        id: o.id,
        pickup: o.pickup.name,
        destination: o.destination?.name || '',
        location: { latitude: o.pickup.latitude, longitude: o.pickup.longitude },
        meters: distance(o.pickup, d.place),
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
        estimate: estimateOf(o),
        note: s.notes?.[o.id] || '',
      }))
    case 'create': {
      save({ ...s, pickup: input.pickup, destination: input.destination })
      call()
      const next = load()
      if (input.note)
        save({ ...next, notes: { ...next.notes, [next.orders[0].id]: input.note.slice(0, 40) } })
      return next.orders[0]
    }
    case 'complete': {
      const extras = [...(s.extras?.[input.id] || [])]
      for (const x of input.extras || []) {
        const added = adjustmentInput(x, 'driver', Date.now())
        if (!added) fail('附加费金额或原因不正确', 'INVALID')
        extras.push({ ...added, by: 'driver' })
      }
      if (driverExtras(extras) > maxExtraTotal)
        fail('附加费合计不能超过 ' + maxExtraTotal / 100 + ' 元', 'INVALID')
      act(input.id, 'complete', '', extras)
      return load().orders[0]
    }
    case 'accept':
    case 'arrive':
    case 'board':
    case 'cancel':
      act(input.id, input.action, input.action === 'cancel' ? input.reason : '')
      return load().orders[0]
    case 'decline':
      if (!declineReasons.includes(input.reason)) fail('请选择拒单原因', 'INVALID')
      save({ ...s, declined: (s.declined || 0) + 1 })
      return { declined: true }
    case 'contact': {
      // Before drop-off both sides may call; afterwards only the passenger, for a day (lost items).
      const o = s.orders.find((x) => x.id === input.id)
      const after =
        s.role === 'passenger' &&
        o?.status === 'completed' &&
        Date.now() < (o.completedAt || 0) + contactWindow
      if (!o || (!active(o) && !after)) fail('行程已结束，请联系客服', 'STATE_CHANGED')
      return { phone: s.role === 'driver' ? '13900001234' : d.phone, masked: false }
    }
    case 'route': {
      // A straight line split into steps stands in for the road route.
      const steps = 12
      const points = Array.from({ length: steps + 1 }, (_, i) => ({
        latitude: input.from.latitude + ((input.to.latitude - input.from.latitude) * i) / steps,
        longitude: input.from.longitude + ((input.to.longitude - input.from.longitude) * i) / steps,
      }))
      return { points, meters: Math.round(distance(input.from, input.to) * roadFactor) }
    }
    case 'rate': {
      const r = ratingInput(input)
      if (!r) fail('请选择 1 至 5 星', 'INVALID')
      const o = s.orders.find((x) => x.id === input.id)
      if (!o || o.status !== 'completed') fail('行程结束后才能评价', 'STATE_CHANGED')
      if (s.ratings?.some((x) => x.orderId === input.id)) fail('已评价', 'STATE_CHANGED')
      const ratings = [
        { id: 'r' + Date.now(), orderId: input.id, ...r, createdAt: Date.now() },
        ...(s.ratings || []),
      ].slice(0, demoListLimit)
      save({ ...s, ratings })
      return {}
    }
    case 'complain': {
      if (!complaintCategories.includes(input.category)) fail('请选择投诉类型', 'INVALID')
      const ticketId = 't' + Date.now()
      save({
        ...s,
        tickets: [
          {
            id: ticketId,
            orderId: input.id,
            category: input.category,
            content: input.content,
            createdAt: Date.now(),
          },
          ...(s.tickets || []),
        ].slice(0, demoListLimit),
      })
      return { ticketId }
    }
    case 'tickets':
      // The demo has no staff, so complaints stay open.
      return (s.tickets || []).map((t) => ({
        id: t.id,
        kind: 'complaint',
        orderId: t.orderId,
        category: t.category,
        content: t.content,
        status: 'open',
        createdAt: t.createdAt,
        mine: s.role === 'passenger',
        canAppeal: false,
      }))
    case 'appeal':
      return fail('演示模式没有客服处理，暂不能申诉', 'FORBIDDEN')
    case 'ratings': {
      // Newest first; a compound cursor continues after its row, a bare number pages strictly older.
      const all = s.ratings || []
      const before = input.before
      const from =
        before === undefined
          ? 0
          : typeof before === 'number'
            ? all.findIndex((r) => r.createdAt < before)
            : all.findIndex((r) => r.id === before.id) + 1
      return all
        .slice(from < 0 ? all.length : from, (from < 0 ? all.length : from) + 20)
        .map(({ id, stars, tags, comment, createdAt }) => ({ id, stars, tags, comment, createdAt }))
    }
    case 'driverStats': {
      const mine = s.orders.filter((o) => o.driverId === d.id)
      const completed = mine.filter((o) => o.status === 'completed').length
      const cancels = mine.filter((o) => o.cancelBy === 'driver').length
      const ratings = s.ratings || []
      const offered = mine.length + (s.declined || 0)
      return {
        score: Math.max(0, 100 - cancels * 2 - (s.declined || 0)),
        accepted: mine.length,
        completed,
        completionRate: mine.length ? Math.round((completed / mine.length) * 100) : 100,
        acceptanceRate: offered ? Math.round((mine.length / offered) * 100) : 100,
        rating: ratings.length
          ? Math.round((ratings.reduce((a, r) => a + r.stars, 0) / ratings.length) * 10) / 10
          : 0,
        ratingCount: ratings.length,
        cancels,
        onlineMinutes: 0,
        rules: scoreRules,
      }
    }
    case 'share':
      return { token: 'demo-' + input.id }
    case 'shared': {
      const o = s.orders.find((x) => 'demo-' + x.id === input.token)
      if (!o) fail('分享链接已失效', 'INVALID')
      return {
        status: o.status,
        pickup: o.pickup.name,
        destination: o.destination?.name || '',
        plate: d.plate,
        model: d.model,
        driver: d.name,
        location: active(o) ? d.place : null,
        updatedAt: Date.now(),
      }
    }
    case 'sos':
      // Acknowledge locally without creating an incident, contacting staff or dialing.
      return { received: true, reporter: s.role }
    case 'nickname':
      s.nickname = input.nickname.trim()
      save(s)
      return {}
    case 'spots':
      return places
        .filter((p) => distance(p, input.location) < 1500)
        .slice(0, 3)
        .map((p, i) => ({ id: 'spot' + i, ...p }))
    case 'help':
      return {
        faq: [
          {
            q: '对行程有疑问怎么办？',
            a: '在订单结束页点「投诉司机」，客服会核对行程轨迹后处理。',
          },
          {
            q: '物品遗落在车上怎么办？',
            a: '行程结束后 24 小时内，可在「我的 · 我的行程」打开这次行程，点「联系司机」。超过 24 小时请拨打客服电话。',
          },
        ],
        hotline: '0433-282111',
      }
    case 'history':
      return s.orders
        .filter((o) => !input.driver || o.driverId === d.id)
        .filter(
          (o) =>
            !input.before ||
            o.createdAt < input.before.createdAt ||
            (o.createdAt === input.before.createdAt && o.id < input.before.id),
        )
        .slice(0, 20)
        .map((o) => ({
          _id: o.id,
          fare: o.status === 'completed' ? metered(s, o)?.fare : undefined,
          pickupAddress: o.pickup.name,
          destinationAddress: o.destination?.name,
          status: o.status,
          createdAt: o.createdAt,
        }))
    case 'feedback': {
      // The server's rules: 1 to 300 characters, at most five a minute.
      const content = typeof input.content === 'string' ? input.content.trim() : ''
      if (!content || input.content.length > 300) fail('请输入有效的反馈内容', 'INVALID')
      const now = Date.now()
      const recent = (s.feedbackTimes || []).filter((t) => t > now - 60000)
      if (recent.length >= 5) fail('提交过于频繁，请稍后再试', 'RATE_LIMITED')
      s.feedback = [content, ...s.feedback].slice(0, demoListLimit)
      s.feedbackTimes = [...recent, now]
      save(s)
      return {}
    }
    case 'feed': {
      const mine = (s.posts || []).filter((p) => p.status === 'published')
      const items = [
        ...mine.map((p) => ({
          id: p.id,
          author: d.name.slice(0, 1) + '师傅',
          staff: false,
          content: p.content,
          createdAt: p.createdAt,
        })),
        {
          id: 'staff-1',
          author: '平台',
          staff: true,
          content: '欢迎使用金达莱出行，这里会发布平台通知和司机动态。',
          // Fixed, so reading it once clears the dot.
          createdAt: Date.parse('2026-01-01T09:00:00+08:00'),
        },
      ].sort((a, b) => b.createdAt - a.createdAt)
      return { items, more: false }
    }
    case 'myPosts':
      return (s.posts || [])
        .map((p) => ({
          id: p.id,
          author: '我',
          staff: false,
          content: p.content,
          createdAt: p.createdAt,
          status: p.status,
          reason: '',
        }))
        .sort((a, b) => b.createdAt - a.createdAt)
    case 'postFeed': {
      const content = String(input.content || '').trim()
      if (!content || content.length > 500) fail('请输入 1 至 500 字的内容', 'INVALID')
      const posts = s.posts || []
      if (posts.filter((p) => p.status === 'pending').length >= 3)
        fail('还有未审核的内容，请等待审核后再发布', 'INVALID')
      s.posts = [...posts, { id: 'post-' + Date.now(), content, status: 'pending', createdAt: Date.now() }]
      save(s)
      return { submitted: true }
    }
    case 'withdrawPost': {
      const post = (s.posts || []).find((p) => p.id === input.id)
      if (!post) fail('只能撤回自己的内容', 'FORBIDDEN')
      if (post.status === 'pending' || post.status === 'published') post.status = 'withdrawn'
      save(s)
      return { withdrawn: true }
    }
    case 'blocklist':
      return s.blockedAt ? [{ id: d.id, name: d.name, plate: d.plate, createdAt: s.blockedAt }] : []
    case 'blockDriver': {
      const order = s.orders.find((o) => o.id === input.id)
      if (!order?.driverId) fail('只能拉黑接过您订单的司机', 'FORBIDDEN')
      s.blockedAt = s.blockedAt || Date.now()
      save(s)
      return { blocked: true, driverId: order.driverId }
    }
    case 'unblockDriver':
      if (input.driverId === d.id) delete s.blockedAt
      save(s)
      return { removed: true }
    case 'deleteAccount':
      reset()
      return { deleted: true }
  }
}
// Where the phone last was. Without the map helper that point is only called 当前位置.
let here: Place | null = null
function located(point: Place, driver: boolean) {
  here = point
  if (!driver) return beside(point)
  const s = load()
  // One phone plays both sides: a call booked elsewhere keeps its driver nearby until it is over.
  const call = s.orders.find((o) => o.status === 'pending')
  if (call && distance(point, call.pickup) > radius) return beside(call.pickup)
  s.driver.place = point
  save(s)
}
// Keeps the idle demo driver close enough to be offered a call from this point.
function beside(point: { latitude: number; longitude: number }) {
  const s = load()
  if (s.driver.activeId || distance(s.driver.place, { ...point, name: '' }) <= radius) return
  s.driver.place = { ...s.driver.place, latitude: point.latitude + 0.004, longitude: point.longitude }
  save(s)
}
// Demo stand-in for the live offer feed: notices when the set of open demo calls changes.
function watchOffers(changed: () => void) {
  let last = offers(load())
    .map((o) => o.id)
    .join()
  const timer = setInterval(() => {
    const next = offers(load())
      .map((o) => o.id)
      .join()
    if (next !== last) {
      last = next
      changed()
    }
  }, 2000)
  return () => clearInterval(timer)
}
// scripts/map-helper.cjs answers with real addresses and road routes on this computer. Without it, or on
// a phone, the demo's own answers stand.
const helper = 'http://127.0.0.1:8788/'
const helperRetryMs = 15000
let helperDownUntil = 0
function mapped(action: 'reverse' | 'route', data: object): Promise<unknown> {
  // Developer Tools, or a preview opened in WeChat for Windows or Mac.
  const computer = ['devtools', 'windows', 'mac'].includes(wx.getDeviceInfo?.().platform)
  if (!computer || Date.now() < helperDownUntil) return Promise.resolve(null)
  return new Promise((resolve) =>
    wx.request({
      url: helper + action,
      method: 'POST',
      header: { 'x-map-helper': '1' },
      data,
      timeout: 5000,
      success: ({ statusCode, data }) => resolve(statusCode === 200 ? data : null),
      fail: () => {
        helperDownUntil = Date.now() + helperRetryMs
        resolve(null)
      },
    }),
  )
}
export const local = {
  request: (async (action, input) => {
    const real = action === 'reverse' || action === 'route' ? await mapped(action, input) : null
    return real || execute({ ...input, action } as Command)
  }) as Request,
  watchOffers,
  role: () => load().role,
  changeRole: (role: Role) => save({ ...load(), role }),
  reset,
  located,
}

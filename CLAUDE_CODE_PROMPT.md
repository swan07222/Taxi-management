# Project: 金达莱出行 (Jindalai Chuxing) — taxi-calling WeChat Mini Program

## Context

This replaces an older taxi-dispatch platform that was too complex. Its driver
side was a standalone app that taxi drivers could not operate. The client's
instructions:

- Keep it simple. It only has to work and make it easy for ordinary people to
  call a taxi.
- Drivers only need to know where someone is calling a taxi, within 2.5 km.
- No app of any kind. The driver side is also a mini program, and login
  decides whether a user is a passenger or a driver.
- No payment system of any kind. This is only a taxi-calling service; the
  fare is paid to the driver offline, by the taxi meter.
- No link to any government or regulatory platform. No security
  classification (等保) work.

An older requirements document lists many more features (KYC, fare
calculation, ratings, appeals, complaint tickets, risk control, roles). Those
are out of scope unless listed below. Do not add features, modules or
infrastructure beyond this file. If something is unclear, stop and ask me.
Do not guess, because the client answers detailed questions directly.

## Hard constraints

- One WeChat Mini Program, one AppID: `wx31df967ddb2b7027` (an existing,
  already registered account). The new code replaces the old program on that
  account; none of the old program's code, domains or backend is reused.
- The mini program must not depend on any server domain from the old
  program. With Cloud Development it needs no server domains at all; if
  something would need one, ask me first.
- Passenger and driver are the same mini program. The role comes from the
  server after login and is checked on every request server-side, not only
  hidden in the UI.
- No payment, no wallet, no fare calculation, no price shown.
- Dispatch is grab-only: a new call is shown to every online driver within
  the radius (default 2500 m, editable in admin). The first driver to accept
  gets it. Acceptance must be atomic, so two drivers can never both win.
- All user-facing text (mini program and admin) is Simplified Chinese.
  Code and comments in English.
- Users include elderly passengers and drivers who are not comfortable with
  phones: large text, large buttons, as few steps as possible, voice and
  vibration for important events.

## Tech stack

### Mini program
- Native WeChat Mini Program with TypeScript (the developer tools' built-in
  TypeScript compile plugin). No uni-app or Taro.
- UI components: TDesign Miniprogram (`tdesign-miniprogram`, Tencent's own
  library), installed by npm and built with the developer tools' "构建 npm".
- Map: the native `<map>` component. Pickup and destination selection:
  `wx.chooseLocation` (WeChat's built-in place picker with search; the
  reference app uses this). Driver navigation: `wx.openLocation`, which hands
  off to the phone's map app. No in-app turn-by-turn navigation.
- Calling: `wx.makePhoneCall` (driver to passenger, passenger to driver, and
  SOS to 110).
- Keep the driver's screen on while on duty: `wx.setKeepScreenOn`.
- New-call alert for drivers while the mini program is open: a short
  pre-recorded audio clip (`wx.createInnerAudioContext`) plus
  `wx.vibrateLong`.
- Main package must stay under 2 MB; put rarely used pages (agreements,
  history) in a subpackage if needed.

### Backend: WeChat Cloud Development (云开发 / CloudBase)
Chosen because the client wants something simple and independent:
- No server to run, and the mini program calls cloud functions through
  `wx.cloud`, so no server-domain whitelist or HTTPS setup is needed for the
  mini program itself.
- The user's identity (OPENID) is provided to cloud functions automatically.
- The cloud database supports geo indexes and `geoNear` queries in meters,
  which covers "drivers within 2.5 km".
- Real-time listening (`watch`) lets the passenger's waiting screen update
  when a driver accepts.

Rules:
- All writes go through cloud functions. Database security rules deny direct
  client writes. Clients may read only their own records.
- Acceptance: a cloud function runs a conditional update
  `where({ _id, status: 'pending' }).update({ status: 'accepted', driverId, ... })`
  and treats `updated === 1` as success, anything else as "already taken".
- Driver order list: while the driver is online and the page is visible,
  poll a cloud function every 5 seconds that runs `geoNear` on pending
  orders within the radius. Do not use `watch` for this list.
- Passenger waiting screen: `watch` on the passenger's own order document,
  with polling as a fallback if the watch errors.
- Driver location: report every 15 seconds while online, and skip a report if
  the driver moved less than 30 m, to limit database writes.
- Use `wx.startLocationUpdate` / `wx.onLocationChange` while in the
  foreground. Use `wx.startLocationUpdateBackground` only as a bonus: phones,
  especially Android, may stop background location after a while, so the
  design must not depend on it. Drivers are expected to keep the mini program
  open while on duty.

### Admin console
- Vue 3 + Vite + TypeScript + TDesign Vue Next, deployed to the cloud
  environment's static website hosting.
- It calls admin cloud functions through the cloud environment's HTTP access
  service. Admin login is a cloud function that checks a bcrypt password hash
  in an `admins` collection and returns a signed token with an expiry; every
  admin function verifies the token.
- One admin role only. No role/permission matrix.

## Data model (cloud database collections)

- `users`: `_openid`, `role` (`passenger` | `driver`), `phone`, `status`
  (`active` | `blocked`), `createdAt`
- `drivers`: `phone` (unique), `name`, `plate`, `vehicleModel`, `status`
  (`active` | `disabled`), `online` (bool), `location` (geo point, geo
  index), `locationUpdatedAt`, `boundOpenid` (set at first driver login)
- `orders`: `passengerOpenid`, `passengerPhone`, `pickup` (geo point, geo
  index), `pickupAddress`, `destination` (optional geo point),
  `destinationAddress` (optional), `status` (`pending` | `accepted` |
  `arrived` | `completed` | `cancelled` | `expired`), `driverId`,
  `cancelBy`, `cancelReason`, `createdAt`, `acceptedAt`, `arrivedAt`,
  `completedAt`
- `feedback`: `openid`, `content`, `createdAt`, `handled`
- `settings`: single document — `radiusMeters` (2500), `orderTimeoutSeconds`
  (300), `serviceCity`, `announcement`
- `admins`: `username`, `passwordHash`
- `adminLogs`: `adminId`, `action`, `target`, `detail`, `createdAt`
  (insert-only)

## Roles and login

- First launch: show the privacy authorization prompt (see "WeChat platform
  requirements"), then get location.
- To place a call, the passenger must have a phone number so the driver can
  call back. Get it once with the phone number quick-verification button
  (`open-type="getPhoneNumber"`), decode it in a cloud function, store it on
  `users`.
- Drivers are created in the admin console (phone, name, plate, vehicle
  model). When a user's verified phone matches an active `drivers` record,
  that user is a driver and sees the driver home. Drivers do not upload
  documents or fill in forms.
- A user who is a driver can still switch to the passenger view if needed,
  but a passenger can never reach driver functions.

## Functional scope

### Passenger
- Home: map centered on the current location, the number of online taxis
  within the radius, the pickup address (current location by default, tap to
  change with `wx.chooseLocation`), an optional destination ("选填"), and one
  large "一键叫车" button. This mirrors the reference app.
- Tapping "一键叫车" in the same tap handler: request a one-time subscription
  message ("司机已接单"), then create the order.
- Waiting screen: "正在为您呼叫附近出租车", elapsed time, a cancel button. If
  no driver accepts within `orderTimeoutSeconds`, mark the order `expired` and
  offer "重新叫车".
- Accepted: driver name, plate, vehicle model, distance, the driver's
  position on the map, a "联系司机" call button. Then "司机已到达" when the
  driver marks it.
- SOS button on the home and trip screens: confirm, then call 110, showing the
  current address so the user can read it to the police.
- Personal center: my trips, feedback, service agreement, privacy policy,
  version number, log out.
- Blocked passengers cannot place calls and see a message to contact
  customer service.
- One passenger can have only one active order at a time.

### Driver
- Home: one large "开始接单 / 停止接单" toggle. Online shows the list of
  pending calls within the radius, nearest first: pickup address, distance,
  minutes since the call, destination if given. New calls trigger the audio
  clip and vibration.
- Tap "抢单": on success show the passenger's pickup on a map, the passenger's
  phone, "导航" (`wx.openLocation`), "拨打电话", "已到达", "乘客已上车（完成）",
  and "取消" with a required reason chosen from a short list. On failure
  show "已被其他司机接单" and refresh.
- A driver can hold only one active order at a time and stops receiving
  calls while they have one.
- Driver center: today's completed calls, log out.

### Admin console
- Login.
- Dashboard: online drivers now, calls today, completed today, expired
  today.
- Drivers: list, add, edit, disable/enable, see online status.
- Passengers: list, block/unblock (for prank or abusive callers).
- Orders: list with filters (date, status, driver, passenger phone), detail
  view with all timestamps and the cancel reason, export the filtered list to
  Excel.
- Feedback: list, mark handled.
- Settings: radius, order timeout, service city, announcement text shown on
  the passenger home.
- Admin log: read-only list of admin actions.
- Passenger phone numbers are masked in lists (e.g. 138****1234) and shown
  in full only on the order detail view.

## WeChat platform requirements (must be handled in code and config)

- `app.json`: declare every location API used in `requiredPrivateInfos`
  (`getLocation`, `chooseLocation`, `onLocationChange`, `startLocationUpdate`,
  `startLocationUpdateBackground`) and `requiredBackgroundModes: ["location"]`.
  Using an undeclared one fails review.
- The account owner must apply for these location APIs in the admin site
  (开发管理 → 接口设置); approval depends on the account's service category.
- The account's privacy guide (用户隐私保护指引) must list location and phone
  number, and the mini program must handle the privacy authorization prompt
  (`wx.onNeedPrivacyAuthorization` with a button using
  `open-type="agreePrivacyAuthorization"`).
- Subscription message template for "司机已接单" is chosen in the admin site
  and its template ID goes in config.
- Phone number quick verification is charged by WeChat per successful call
  (1000 free trial calls per account). Call it only once per user.
- Put the AppID, cloud environment ID and template IDs in one config file,
  not scattered through the code.
- Logo: use a placeholder; the client will provide the real one.

## Out of scope (do not build)

- Payment, wallet, refunds, fare calculation or display.
- Driver self-registration, document upload, ID/face verification, document
  expiry reminders.
- Assignment dispatch, service scores, ratings, appeals, complaint tickets.
- In-app navigation, route recording, virtual phone numbers, trip sharing,
  fatigue/detour alerts.
- Regulatory platform integration, security classification work.
- Multiple admin roles, geofencing, analytics beyond the dashboard counts.
- A native app or any second mini program.

## How to start

Do not generate everything at once:
1. Propose the folder layout (`miniprogram/`, `cloudfunctions/`, `admin/`),
   the collection indexes and security rules, and the list of cloud functions
   with their inputs and outputs. Wait for my approval.
2. Build the passenger call flow and the driver grab flow end to end first,
   testable in the WeChat developer tools with two simulator accounts.
3. Then the admin console.

# 金达莱出行 | WeChat Mini Program implementation plan

**Status** — Original proposal. See the [implemented architecture](README.md) and [deployment checklist](deployment/README.md) for current behavior. The implementation groups the Mini Program operations and scheduled cleanup in the orders function and isolates staff requests in the admin function. Local tests have passed. Connected acceptance and publishing are pending.

## 1. First milestone

Demonstrate a complete taxi pickup in WeChat Developer Tools with two identities. A passenger calls a taxi without entering a destination. An eligible driver within 2,500 metres sees the pickup, accepts it, contacts the passenger, marks arrival and confirms boarding. Both users can reopen the Mini Program and resume the correct state. Boarding ends the service.

Use one native WeChat Mini Program and the existing AppID `wx31df967ddb2b7027`. Build both roles in TypeScript with the WeChat compiler, TDesign Miniprogram and CloudBase. Use Simplified Chinese throughout the product and English in code and comments. Use a temporary logo. Keep the new deployment independent of the previous backend, domains and code.

Exclude payments, fare displays, driver document uploads, automatic assignment, ratings, appeals, complaint tickets, trip recording, regulatory connections and security classification work.

## 2. What users see

**Passenger.** Follow the reference recording at 00:03–00:33 and 00:42–00:48. Use a large native map, a clearly marked pickup point, nearby available taxi count, a white bottom panel and a wide green 一键叫车 button. Default to the current location. Let users change the pickup or choose an optional destination with `wx.chooseLocation`. Show the selected address prominently so a passenger can catch a wrong pickup. Recalculate availability around the chosen pickup. Use large text and controls by default. Omit points and the extra service selector.

**Waiting.** Show 正在为您呼叫附近出租车, elapsed time and 取消叫车. Offer 重新叫车 on expiry. On acceptance show the driver's name, plate, vehicle model, map position, distance and 联系司机. Show 司机已到达 when the driver confirms arrival. Provide a confirmed SOS call to 110 with the passenger's current address on home and active order screens. Keep the actual location distinct from a manually selected pickup.

**Driver.** Show 开始接单 or 停止接单 as the main control. While available, show nearest pickups first with distance, waiting time and optional destination. Alert once per new call with recorded speech and vibration. Keep the screen awake on duty. After 抢单 succeeds, replace the list with the pickup map, contact number, 导航, 拨打电话, 已到达, 乘客已上车（完成） and 取消. Require a short preset cancellation reason. Use `wx.openLocation` and `wx.makePhoneCall`. Restore listening after a terminal state if still on duty.

## 3. Proposed workspace

```text
project.config.json             WeChat Developer Tools roots, AppID, TypeScript compiler
miniprogram/
  app.ts, app.json, app.wxss    Startup, privacy declarations and shared styles
  config/                       Generated public environment and template settings
  pages/entry/                  Identity, privacy, phone verification and role routing
  pages/passenger/              Home, waiting and pickup tracking
  pages/driver/                 Duty list and active pickup
  pages/account/                Personal center and feedback
  subpackages/records/          Trip history and agreements
  components/                   Shared map controls, privacy prompt and large actions
  services/                     Typed cloud calls, location, subscriptions and alerts
  assets/                       Placeholder logo, markers and short audio
cloudfunctions/
  session/ passenger/ driver/ orders/ feedback/ expireOrders/
  adminAuth/ admin/             Staff HTTP functions only
admin/                          Later phase, staff only
  src/views/ src/api/           Vue 3, Vite, TypeScript and TDesign Vue Next
```

Use one public configuration source for AppID, cloud environment ID and subscription template IDs, generating the required WeChat project fields at build time. Keep server secrets outside the client. Build npm dependencies in WeChat Developer Tools and check the main package stays below 2 MB.

## 4. Delivery sequence and acceptance gates

| Phase | Work | Ready when |
| --- | --- | --- |
| 0. Confirm environment | Verify the new CloudBase environment, database version, account permissions, phone verification, subscription template and address lookup. Confirm the operating assumptions below. | Two test identities can be distinguished and the location and database approach is verified. |
| 1. Native foundation | Replace QuickStart screens after approval. Configure TypeScript, TDesign, privacy, first phone verification, server-side role lookup and a test driver record. | Passenger and driver reach the correct home. A passenger cannot call driver functions. |
| 2. First working pickup | Implement the two-user demonstration, availability, atomic acceptance, cancellation, expiry, reconnect and notification handling. | The two-account walkthrough passes. Concurrency tests prove one winner per call and one active call per user. |
| 3. Complete the Mini Program | Finish SOS, trip history, feedback, agreements, version, logout, driver's daily count, announcements and blocked-account messages. Test large text, denied permissions and missing connectivity. | Testers can complete the flow on Android and iOS. Package size and Chinese copy pass review. |
| 4. Staff console | Build the console on CloudBase static hosting with HTTP access to admin functions. Use one admin role, expiring signed tokens and bcrypt password verification. | Staff can manage drivers, block passengers, review and export orders, handle feedback, edit settings and inspect logs. |
| 5. Release checks | Verify privacy guide, location declarations and approvals, final logo, test build, access rules and production configuration. | Review a WeChat trial build with the client before replacing the existing release. |

## 5. CloudBase collections and indexes

Use the seven collections from the brief. The extra fields below support concurrency, expiry and recovery. Validate indexes against the selected environment before deployment. A plus sign indicates a compound index, with newest dates first for lists.

| Collection | Proposed indexes | Purpose |
| --- | --- | --- |
| users | Unique identity by OPENID as document ID, phone, createdAt | Role, verified phone, account status and activeOrderId |
| drivers | Unique phone, boundOpenid, geospatial location, status + online + lastSeenAt | Admin roster, first-login binding, availability and activeOrderId |
| orders | Geospatial pickup, status + expiresAt, passengerOpenid + createdAt, driverId + createdAt, passengerPhone + createdAt, status + createdAt, createdAt, completedAt, expiredAt | Nearby calls, expiry, history, filters and dashboard counts |
| feedback | handled + createdAt | Staff review queue |
| settings | Fixed document ID | Radius, timeout, service city and home announcement |
| admins | Unique username | Password hash and admin identity |
| adminLogs | createdAt, adminId + createdAt | Append-only action history |

Store server timestamps for creation, acceptance, arrival, completion, cancellation and expiry. Store a deadline at creation. Use server time for eligibility and reporting. Use a client request ID for safe retries of the same call.

### Access rules

- Deny all direct client writes. Deny direct client reads on every collection by default.
- For a database supporting document rules, allow the passenger's order listener only where authenticated OPENID equals the order's passengerOpenid. Scope the listener by owner and order ID. Keep driver phone and live position out of the watched document. Retrieve them through an authorized function during pickup only.
- If the environment uses database_v2, leave direct reads closed and use authenticated order polling pending approval. CloudBase documents the differences in [security rules](https://docs.cloudbase.net/database/security-rules/) and [real-time listening](https://docs.cloudbase.net/database/realtime).
- Resolve OPENID from trusted cloud context on every Mini Program call. Validate role, account status and order ownership server-side. Match verified phones to enabled driver records. Prevent binding a driver already linked to another identity. Allow drivers to use passenger view without granting passengers driver privileges.
- Return no passenger phone in nearby results. Reveal it only to the winning driver during the active pickup. Mask passenger phones in staff lists, logs and exports. Only authorized order detail shows the full number in the console. Verify the staff token on every protected request and log mutations and exports.

## 6. Cloud functions and contracts

Each group below is one deployable function with an allowlist of actions. The caller supplies action inputs only. The server determines identity and permissions. Return typed data or a stable error code mapped to Chinese copy. Paginated lists return items and a next cursor.

| Function and action | Inputs | Output |
| --- | --- | --- |
| session.login / verifyPhone | None / WeChat phone code | Role, verification state, account status, active order reference |
| session.logout | None | Signed-out state, driver off duty |
| passenger.home | Pickup coordinates | Available taxi count, service city, radius, announcement |
| orders.create | Request ID, pickup point and address, optional destination and address, subscription choice | Order ID, status, createdAt, expiresAt |
| orders.get | Order ID | Participant-specific status, timestamps, permitted contact and pickup map data |
| orders.cancel | Order ID, reason required for driver | Final state and cancellation time |
| orders.history | Cursor, page size | Passenger's own trip summaries |
| driver.setDuty / reportLocation | Online flag and initial position / current point | Availability and last accepted update |
| driver.nearby | Current foreground location | Pending calls ordered by distance, waiting time and optional destination |
| driver.accept | Order ID, current location | Assigned pickup details or unavailable, busy, expired or out-of-range result |
| driver.arrive / complete | Order ID | Updated state and timestamp |
| driver.today | None | Today's completed pickups |
| feedback.submit | Text | Feedback ID |
| expireOrders | Scheduled invocation only | Number of overdue calls closed |
| adminAuth.login | Username, password | Signed token and expiry |
| admin.dashboard | None | Online drivers, today's calls, completions and expiries |
| admin.drivers | List filters or create, edit, enable, disable with record fields | Driver page or updated record |
| admin.passengers | List filters or user ID and block status | Masked page or account status |
| admin.orders / orderDetail / exportOrders | Date, status, driver, passenger phone and cursor, or order ID for detail | Masked page, full detail or filtered Excel file |
| admin.feedback / handleFeedback | Filters and cursor / feedback ID | Feedback page or handled status |
| admin.settings / saveSettings | None / radius, timeout, city, announcement | Current validated settings |
| admin.logs | Cursor and page size | Read-only admin action page |

## 7. Dispatch and recovery

1. **Create.** Get phone verification once if needed. Request the one-time 司机已接单 subscription from the call button gesture. A refusal must still allow the call. In a server transaction, check the passenger's active order, create the pending order and reserve the passenger. Return the same order for a duplicate submission.
2. **Find.** While on duty, available and visible, poll every five seconds using an indexed [geoNear query](https://docs.cloudbase.net/api-reference/server/node-sdk/database/aggregate/stages/geoNear). Filter by pending status, deadline and configured radius around the pickup. Report location every 15 seconds when movement reaches 30 m. Refresh presence separately on a slower heartbeat so parked drivers remain visible and disconnected drivers age out. Stop polling while busy or hidden.
3. **Accept.** Recheck eligibility, distance, deadline, order status and driver availability in a server transaction. Use document IDs to read and update the order and driver reservation together. Reject self-acceptance. A retry by the winner returns the existing assignment. Other drivers see 已被其他司机接单 and refresh. Send the subscription notification only after commit. Notification failure must never undo acceptance.
4. **Track.** Watch the passenger's own order when supported. Fall back to polling on listener failure. Refresh the assigned driver's position through orders.get while the pickup screen is visible. Resume from server state after reconnecting.
5. **Finish.** Allow pending → accepted → arrived → completed. Pending can expire. Authorized cancellation ends the current call under the agreed cancellation policy. Release the relevant reservations in the same transaction. Enforce expiry on access even if scheduled cleanup is late.

**Design choice for review.** A conditional update on a single order prevents two winners for that order. Two simultaneous requests from one driver for different orders also need a shared driver reservation. Use [CloudBase document transactions](https://docs.cloudbase.net/database/transaction) to enforce both limits. Confirm SDK support in phase 0.

## 8. Tests before staff console work

- Use one passenger and one driver in Developer Tools. Complete a call with no destination, then repeat with a different pickup and a destination. Verify contact access, arrival, boarding and return to availability.
- Test 2,499 m, 2,500 m and 2,501 m with controlled coordinates. Check the radius is measured from the selected pickup. Confirm stopped, busy, disabled and disconnected drivers are excluded.
- Use concurrent test requests with additional test identities for two drivers claiming one order, one driver claiming two orders, passenger double taps, cancellation versus acceptance and acceptance at expiry. Check resulting records and reservations.
- Simulate a rejected subscription, location denial, a dropped listener, a stale session, a parked driver and a restart mid-pickup. Verify retry after the default 300-second timeout.
- Verify cross-account reads, direct writes, forged roles and unauthorized phone access fail. Use controlled test numbers for call checks and never place a live emergency call during testing.
- Check real devices for audible alerts, vibration, screen wake, map handoff, phone authorization and subscription delivery.

## 9. Decisions and dependencies

| Item | Proposed starting point |
| --- | --- |
| Driver availability | Drivers keep the Mini Program visible while listening. Do not promise locked-screen or background alerts. |
| Cancellation after acceptance | A driver cancellation tells the passenger immediately and offers one-tap rebooking. Confirm whether automatic rebooking is preferred and when passenger cancellation should close. |
| Service city | Confirm the launch city. Do not infer it from the reference map. |
| Pickup address | Test automatic address resolution in the chosen environment. If unavailable, use 当前位置 and manual place selection for the demo. Confirm an address provider before adding any external dependency. |
| Account setup | Verify CloudBase environment ID and version, approved location capabilities, privacy guide, phone access and notification template ID. Use a placeholder logo until supplied. |

The working defaults from the project brief are grab-only dispatch, a 2,500 m radius and a 300-second wait. Both numeric settings are editable by staff. A new external domain, background delivery requirement or change to the dispatch model needs review before implementation.

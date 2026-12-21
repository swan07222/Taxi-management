# Coverage matrix

Maps each area of the refactoring brief (§3) to the tests that exercise it. Status as of 2026-12-21, Node 24.15, PostgreSQL 16.3 on Windows.

- **Pass**: an automated test asserts the case and it passed in this run.
- **Manual**: needs WeChat DevTools, a device or staging; see the linked guide.
- **Gap**: no test found. Listed so it can be scheduled.

`unit` means `npm test` (including review regressions). `pg` means `npm run test:postgres` (isolated database). `load` means `npm run test:load`.

| Area | Case | Status | Where |
| --- | --- | --- | --- |
| Identity and accounts | Consent required, versions renew without SMS | Pass | integration: *consent and verified SMS…*; journeys: *returning user can renew consent…* |
| | SMS expiry, five-try lockout, 60 s resend, last-slot race | Pass | integration: *SMS codes expire…*, *consuming a challenge…*; pg: *simultaneous requests for last SMS slot* |
| | Phone binds once, test number off in production | Pass | integration: *a phone binds to one WeChat account…*, *the test number…* |
| | Deletion during and after trips, retained bans, stale workers | Pass | integration: *account deletion erases…*, *timer resumes an interrupted deletion…*; dispatch-fixes 1 |
| | Logout and role switching | Pass | client: *login routes unverified users…*; journeys: *demo booking… role switching* |
| Driver onboarding | Validation, rejection, resubmission, approval | Pass | journeys: *driver application validates locally…*; security: *driver applications are validated server side*, *administrators approve or reject…* |
| | Duplicate plates (normalized) | Pass | pg: *normalized plate uniqueness* |
| | Paper expiry blocks duty, 30-day reminders | Pass | integration: *expired papers block going online…*; admin-scope: *expiring papers view…* |
| | Vehicle edits wait for review; suspension and reinstatement | Pass | integration: *drivers edit photo and tags…*; pg: *phone masking, suspension reason… reactivation* |
| | Document upload failure on device | Manual | docs/mini-program-ux.md |
| Location and eligibility | Radius inclusive, 2,500 m cap, 2499/2500/2501 m | Pass | transitions: *eligibility is inclusive…*; demo: *radius is inclusive…*; pg: *2499, 2500, 2501 metres* |
| | Offline, paused, busy, suspended drivers excluded | Pass | transitions; integration: *a driver on a break…*; demo: *only available drivers…* |
| | Permission denial and manual pickup | Pass | journeys: *stale location response…*, *foreground driver can recover…* |
| | Invalid points | Pass | demo: *rejects invalid points…*; realtime: *viewport… rejects malformed bounds* |
| Dispatch | One winner, one driver cannot take two, self-accept | Pass | orders: *only one driver wins…*, *one driver cannot grab two…*; transitions: *a passenger cannot accept their own call* |
| | Idempotent create, one active order per passenger | Pass | orders: *one active order per passenger and idempotent retry*, *delayed booking retries…* |
| | Cancellation vs acceptance, competing expiry workers | Pass | orders: *cancellation racing acceptance…*; pg: *concurrent expiry of 6000 calls* |
| | Live offer blocks a second offer; reassignment cooldown | Pass | dispatch-fixes 3; pg: *assignment candidates skip drivers holding a live offer* |
| | Contention at scale | Pass | load: 1,000 participants per role |
| Order lifecycle | Every state × event × actor | Pass | transitions: *every state, event and actor follows the transition table* |
| | Cancellation reasons, riding not cancellable | Pass | transitions; demo; dispatch-fixes 4 |
| | Lost response, restart, manual rebooking | Pass | journeys: *lost order detail response…*, *expiry requires manual rebooking…*; recovery: *a delayed create reply…* |
| | Staff closure of overdue trips | Pass | integration: *only authorized staff can release…*; metering: *staff closing an overdue trip…* |
| Metering and fares | Speed cap, implausible jumps, thinning | Pass | metering: *extend drops a point…*, *running distance never drops…*, *billed distance is capped…* |
| | Duplicate and out-of-order GPS points | Pass (new) | metering: *extend ignores a duplicate report and one stamped before the last point* |
| | Free wait, night boundaries and midnight in China time, whole fen | Pass | fare: all tests |
| | Lines sum to total, staff reductions, extras cap | Pass | fare; metering: *driver extras are capped…* |
| | Historical fare stable after rule change | Pass | metering: *the fare rule saved at booking…* |
| | Retry after settlement | Pass | orders: *late completion is scoped to the original driver…* |
| Safety and privacy | Masked numbers, no real number on failed bind | Pass | dispatch-fixes 5, 5b; orders: *losing driver cannot read contact*, *stale reservations never disclose…* |
| | Shared trip: owner-only, stable token, hides numbers, expiry | Pass (new) | integration: *a trip share link is owner-only…*; miniprogram-fixes: client share handling |
| | SOS delivery before GPS, retry identity, late fixes, staff access and erasure | Pass | miniprogram-fixes, dispatch-fixes, admin-scope, PostgreSQL and admin-ux fixtures |
| | Area filtering before the 50-result limit and regional counts beyond 5,000 orders and 2,000 drivers | Pass | dispatch-fixes and PostgreSQL dense area fixture |
| | SOS by either party, never dials in demo | Pass | dispatch-fixes 9; journeys: *simulated SOS never dials…*; miniprogram-fixes: driver emergency button |
| | Detour, long stop, frequent-cancel alerts | Pass | metering: *a route far longer…*; dispatch-fixes 4 |
| | Audio, vibration, notification refusal on device | Manual | docs/mini-program-ux.md |
| Service quality | Rating once, complaint, appeal restores score | Pass | integration: *a metered trip ends with extras, then a rating…* |
| | Rating pagination with ties | Pass | miniprogram-fixes: *driver ratings load more…*; integration: *history cursor survives… equal timestamps* |
| | Feedback rate limit | Pass | integration: *feedback rate limit is per account…* |
| Staff operations | Session expiry, sign-out, lockout | Pass | admin-scope: *signing out ends the session…*, *parallel wrong passwords…*; security: *admin actions reject… expired tokens* |
| | Area scope on every read and mutation | Pass | admin-scope: first two tests |
| | Exports masked, audited, stable under inserts | Pass | security: *order lists and exports cannot disclose…*; admin-scope: *every export page is audited…*; integration: *admin exports preserve filters…* |
| | Role hierarchy, ban confirmation | Pass | admin-scope: *staff accounts and roles…*; integration: *banning needs a second confirmation…* |
| | Browser smoke and SOS pagination | Pass | scripts/admin-smoke.cjs and scripts/admin-ux.cjs with local fixtures |
| Real time and lifecycle | Ticket single use, shutdown during claim | Pass | gateway: both tests |
| | Disconnect, reconnect, stale offers, hide/show | Pass | recovery: all tests; realtime: *failed watchers back off…* |
| | Committed PostgreSQL notification over WebSocket | Pass | pg: *committed PostgreSQL notification through authenticated WebSocket* |
| | Redis outage and polling fallback | Gap | CI starts Redis but no test stops it mid-run |
| | Network switch on a phone | Manual | device check |
| UI and packaging | Demo isolation from release, no secrets in package | Pass | package: *isolated production package…*; demo: *demo restricted to development builds* |
| | Role-specific navigation and daily fare display | Pass | tab-dock: *bottom navigation keeps the current map alive…*; screens: *the driver dashboard shows units…* |
| | Repaints send only changed fields | Pass | client: *repaints send only changed fields* |
| | Loading, retry, error states | Pass | screens: *a read that never answers…*; journeys: *a failed history request is retryable* |
| | Small screens, font scaling, contrast, night mode | Manual | docs/mini-program-ux.md |
| Data protection | Backup restore, grants, role change rechecked | Pass | pg: *pg_dump restore…*, *read and write permissions rechecked…*, *independent service logins…* |
| | Pool saturation bounded | Pass | pg: *bounded pool rejects excess work…* |

## Review regression coverage

Numbers refer to the 36 findings in the project-wide review. The checks below use fixtures unless the deployment guide calls for staging.

| Findings | Change | Where to verify |
| --- | --- | --- |
| 1, 16, 17 | Late SOS replies count until the overall deadline. Retries keep the newest fix and freshness uses acquisition time. | `miniprogram-fixes.test.cjs` |
| 2 | Alerts, tickets and announcements use the same timestamp and ID cursor as other console lists. | `integration.test.cjs` row 21 and `admin-ux.cjs` |
| 3, 22 | Both reassignment paths clear masked numbers. The service rejects stale replies, queues revocation and renews expired numbers. | `dispatch-fixes.test.cjs`, `integration.test.cjs`, PostgreSQL trigger test |
| 4, 24 | The server issues file IDs per owner and document kind. The ledger tracks pending, current and retired files for cleanup. | Ownership and deletion tests in `integration.test.cjs` and `dispatch-fixes.test.cjs`, PostgreSQL document rejection |
| 5, 21 | Shared views check the live reservation in a consistent snapshot and keep polling through reassignment. | `integration.test.cjs`, `miniprogram-fixes.test.cjs` |
| 6–8, 29 | The control schema keeps job history and the latest erasure request. Queue admission is serialized. Restored drivers wait for booking reconciliation before full erasure. | Loopback `test-postgres.cjs` runs the actual backup and restore worker twice against one snapshot. |
| 9, 10, 20 | SQL excludes ineligible recipients before limiting results. Staff and automatic assignment recheck eligibility under lock. | PostgreSQL dense area and opt-in tests, staff dispatch integration test |
| 11–13 | Staff must identify the reviewed assignment. Former drivers clear the trip. Direct offers take priority and keep their response controls. | Staff dispatch integration test and `miniprogram-fixes.test.cjs` |
| 14, 23 | A revision identifies the reviewed submission. Replacing identity images clears face verification. | Document replacement integration test |
| 15, 33, 36 | The UI uses configured choices. Completed trips include complaint state. Duplicate and late feedback responses respect the current trip. | Metered trip integration test and late feedback controller test |
| 18, 19 | Notification completions check a unique attempt token. The watchdog rechecks silence while holding the order lock. | Delayed acceptance and silent trip integration tests |
| 25 | Audit targets omit phone blacklist keys. Historical display redacts phone numbers. | PostgreSQL blacklist removal and console log projection |
| 26–28 | Booking checks all enabled areas. Map scope is applied before limiting results. Seven-day rankings aggregate boarded trips. | Area 201 integration test and PostgreSQL cases for driver 2,051 and 5,001 pickups |
| 30 | Shared dispatch point types include riding, with a console label, colour and filter. | `dispatch-review.test.cjs` and console type check |
| 31, 32 | Active notices block area deletion. Withdrawn notices are archived. Targeting considers the pickup before selecting a message. | PostgreSQL area removal test and regional announcement integration test |
| 34, 35 | Idle clients compare numeric versions. Production checks use effective template IDs and validate field mappings. | `miniprogram-fixes.test.cjs` and `package.test.cjs` |

- Staging still needs a private bucket with independent identities, real notification templates, masked-number provider expiry and revocation, and an isolated recovery drill using managed backups.

## Open gaps

1. **Redis outage during delivery.** Add a gateway test that drops the Redis client mid-stream and asserts clients fall back to polling without duplicate offers.
2. **Device-only checks.** Upload failures, audio and vibration, network switching, font scaling and night mode need WeChat DevTools or a phone.
3. **Business decision.** Whether a staff reduction larger than the fare should be rejected at entry rather than clamped (fare.test currently asserts the clamp keeps lines consistent).

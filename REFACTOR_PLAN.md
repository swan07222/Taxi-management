# Refactoring plan

## Baseline and boundaries

The starting point is the existing working tree, including its uncommitted review fixes and migrations 015 and 016. Node 24.15.0 and npm 11.12.1 reported installed dependencies in all six packages. The initial `npm run verify` passed formatting, lint, component packaging, strict shared and Mini Program compilation, 260 tests, server checking, Vue checking and Vite production bundling.

The Mini Program uses typed operations with local and cloud implementations. Vue staff views use a separate HTTP API and WebSocket wakeups. The two cloud functions and the gateway deploy independently. Edit shared rules in `shared/domain`, server sources in `backend/common` and generated copies only through the build. Preserve transaction boundaries, lock order, public exports, persisted shapes, roles, redaction, Chinese copy and templates. The initial refactor required no schema or package upgrades. The subsequent recording and upload fixes need migrations 017 through 019 before deployment.

## Work in priority order

- [x] **0. Inspect and baseline.** Inventory source, manifests and tests. Save a local comparison snapshot to distinguish edits from existing work.
- [x] **1. Dispatch reads.** Characterize mixed area offers, then batch distinct area lookups and share the SQL radius prefilter. Check fallback rules, disabled areas, assignment priority, exact distances and page limits. Avoid a cross-request cache that could serve stale rules.
- [x] **2. Metering and order orchestration.** Reuse one unrounded GPS leg and one speed cap calculation across the two completion paths. Separate order detail reads from mutations and split acceptance checks from persistence. Preserve the last-report clock for staff, current clock for drivers, read-only escalation, notification ordering and idempotency.
- [x] **3. Staff reads.** Consolidate cursor sorting and projection, trim unneeded fields and reuse a presence read. Preserve scope before pagination, offset compatibility, equal timestamps, audit and masking. Keep complaint flagging specific to staff.
- [x] **4. Client state.** Compare SOS IDs once and isolate passenger share requests from view rendering. Verify reorder, removals, failed requests, explicit retry and stale responses. Keep the current UI and refresh cadence.
- [x] **5. Gateway and cleanup.** Isolate handshake validation and bounded waits. Preserve protocol checks, listener cleanup and shutdown during an upgrade. Check unused symbols and dependencies against build, tests and runtime use before removing anything.
- [x] **6. Validation and review.** Run focused regressions, full verification, WeChat build, contention tests and the isolated PostgreSQL 16 fixture. Review the delta, record measurements and list manual gaps.

## Review follow-up

- [x] Queue driver alerts after commit on each automatic offer. Match the driver and deadline before spending an opt-in. Test declines, releases, passenger polling, timeouts, retries and stale delivery attempts.
- [x] Preserve the order link on recording retries. Use [migration 017](backend/database/017_recording_bindings.sql) to retain retired binding IDs for 24 hours after expiry or retirement, whichever is later. Verify lookup after revocation and cleanup under service roles. Follow the [upgrade instructions](deployment/README.md) before rollout.
- [x] Use one 20-item limit for the dictionary, options and trip completion. Test the count and ¥100 total independently.
- [x] Keep pickup announcements scoped to their selection. Verify the login notice returns on a move, failed request or late reply.

### Second review

- [x] Preserve driver-reported SOS coordinates when unlinking a passenger. Check late GPS updates and subsequent driver erasure.
- [x] Verify nonempty cloud uploads outside row locks and recheck ownership under lock. Require [upload confirmations](backend/database/018_upload_confirmations.sql) before staff approval. Verify cleanup and document how to reconcile older records.
- [x] Reject conflicting recording callbacks atomically, preserving the original media and order.
- [x] Remove obsolete fee drafts on a dictionary refresh, retaining valid amounts and recomputing the total.
- [x] Bound the complaint sheet and scroll its categories. Check both ends of a 20-item list and long labels on small screens.

### Recording privacy review

- [x] Detach media on passenger erasure and scrub previously anonymized trips with [migration 019](backend/database/019_recording_privacy.sql). Serialize incoming callbacks with erasure and verify that a late retry cannot restore audio.
- [x] Enforce the same 24-hour grace period after binding expiry for current and historical mappings. Keep the original deadline when the timer clears expired numbers. Check both sides of the cutoff.

## Initial review

The largest modules mix responsibilities. The 738-line PostgreSQL adapter contains both generic persistence and workload-specific SQL. The 522-line order service combines booking, detail projection and transitions. Both mobile controllers exceed 530 lines. Keep high-risk changes incremental. Server JavaScript has weaker type checks than the strict shared and mobile TypeScript. Prefer typed domain results, narrow error handling and named helpers to a service-wide language migration. Existing exports and generated deployment files can look unused in a single-package search.

## Results after the first review

| Measure | Starting tree | Refactored tree |
| --- | ---: | ---: |
| Passing Node tests | 260 | 266 |
| Area reads for 50 distinct areas and one extra assigned call | 50 | 1 |
| Driver presence reads for a staff detail view of a silent, non-overdue ride | 2 | 1 |
| Spherical distance calculations per accepted GPS leg with an existing running total | 3 | 1 |
| SOS comparison for 500 unchanged IDs, median milliseconds | 0.521 | 0.027 |
| Order service lines | 522 | 412 |
| Order transition function lines | 86 | 42 |
| Driver refresh function lines | 70 | 29 |
| Gzipped admin entry chunk, kB reported by Vite | 90.59 | 90.66 |

The query and distance counts come from instrumented Node fixtures in [dispatch](tests/dispatch-fixes.test.cjs), [integration](tests/integration.test.cjs) and [metering](tests/metering.test.cjs). The local SOS microbenchmark compared the original comparison logic with [sosChanges](frontend/admin/src/lib/pending.ts) using a Vue ref for the previous response. Each version warmed up for 100 calls, then ran seven batches of 100 comparisons. These timings exclude networking, alerts and rendering. Source lengths include comments and reflect work moved into named helpers.

An additional local comparison replayed 10,000 deterministic GPS samples against both versions. Routes and accepted leg distances matched across 7,941 accepted samples, 2,059 rejected samples and six thinning events.

## Verification

The second review run includes concurrent account, history and admin edits. The earlier measurements above describe the first review snapshot.

| Check | Result |
| --- | --- |
| `npm run verify` | Passed Prettier, ESLint, component preparation, TypeScript, all 270 tests with zero skipped, server checks, Vue checks and Vite production build. |
| `npm run build:wechat` | Passed, packaged 29 TDesign files. |
| `npm run test:load` | All four contention cases passed with 1,000 participants per role. These also run in the main suite. |
| `npm run test:postgres` | Passed on a disposable PostgreSQL 16.3 loopback cluster, including migration compatibility, spatial boundaries, permissions, SOS, authenticated WebSocket delivery, backup restore and concurrent expiry of 6,000 calls. |
| `node scripts/test-simulator.cjs` | Passed passenger and driver journeys, history, expiry, retry, both ends of a 20-category complaint list and application review with simulated WeChat APIs. |
| `scripts/admin-smoke.cjs` and `scripts/admin-ux.cjs` | Passed during the first review in Chromium with intercepted requests and an isolated fixture build. |
| Working tree review | Compared authored source changes with the initial snapshot and ran `git diff --check`. The complaint sheet uses a bounded scroll view. Migrations 017 and 018 are additive. No new dependencies are required. |

A Chromium layout fixture using the complaint sheet styles kept the first and last categories reachable at 320×360, 320×480, 375×667 and 414×896 with enlarged text. Live storage requests and physical WeChat devices remain staging checks.

## Decisions and follow-up

- Retained the Rollup pin used by Vite and compatibility exports used by other packages or tests. The review found no dependency that could be safely removed. Removed redundant work such as the second assignment of the redispatch exclusion list. TypeScript now checks unused parameters in all four configurations. Required callback positions use an underscore when unused.
- Share links now have one typed state. A malformed token follows the existing retry path. Malformed SOS lists follow the console's failed-refresh path and leave the last good counts intact.
- The PostgreSQL adapter and mobile controllers remain large. Separate SQL by workload when changing those queries, keeping the transaction and pool lifecycle central. Add narrow repository types as server handlers change. The server still uses non-strict JavaScript checking.
- Run the PostGIS and real Redis CI variants before deployment. Use staging for end-to-end latency and pool measurements. Follow the [coverage matrix](docs/coverage-matrix.md) for real-device GPS, audio, notifications and provider checks. These were outside the local fixture runs.

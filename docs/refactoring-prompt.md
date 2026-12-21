# Refactor 金达莱出行 / Taxi-management

Act as the principal engineer responsible for this repository. Inspect the current checkout, implement a production-quality refactor in small, reviewable steps, and verify the result. Continue through implementation and testing after presenting your initial findings. Deliver working code, tests, and updated documentation.

Prioritize data integrity, privacy, and correct trip outcomes first. Then improve measured performance, reliability, maintainability, developer experience, and operational cost. Preserve the existing Chinese user experience and business rules. Keep unrelated feature development, UI redesign, payment integration, and platform rewrites out of scope.

## 1. Establish the baseline

- Read repository instructions, Git status and diffs, README, deployment guide, test scripts, CI workflow, project.config.json, package manifests, and ignore rules. Preserve existing edits and untracked work. Record pre-existing failures separately. Work locally. Leave commits, pushes, branch deletion, deployments, and live data changes to a separate explicit request.
- Map each entry point to its consumers, authorization checks, domain rules, database writes, external effects, and recovery path. Inventory every Mini Program operation, staff action, scheduled job, gateway message, and page route. Use this inventory to catch cases missing from the checklist below.
- Resolve documentation drift using executable behavior, tests, migrations, and product requirements. The README introduction says service ends at boarding. Inspect shared/domain/dispatch.ts, shared/domain/fare.ts, backend/cloudfunctions/orders/service.js and trips.js. Preserve riding, completion, metering, and service quality. Verify precisely when each reservation is released and correct stale documentation. Flag genuinely ambiguous business decisions and continue independent work.
- Run baseline checks. Rank findings by severity, frequency, user impact, and evidence. Give file paths, reproduction steps, proposed change, and acceptance criteria for high-priority items. Fix confirmed defects with regression tests. Keep behavior changes distinguishable from structural cleanup.

## 2. Strengthen existing boundaries

| Location | Responsibility |
| --- | --- |
| frontend/miniprogram/ | Native WeChat pages, components, controllers, presenters, platform adapters, and isolated demo services |
| frontend/admin/ | Vue 3 staff views, composables, API client, session handling, tables, and exports |
| backend/cloudfunctions/orders/ | WeChat identity, passenger and driver operations, trip lifecycle, integrations, and maintenance |
| backend/cloudfunctions/admin/ | Staff sessions, authorization, queries, mutations, and audit records |
| backend/common/ | Server-only contracts and PostgreSQL infrastructure |
| backend/realtime/ | Authorized WebSocket delivery, connection lifecycle, and ticket handling |
| backend/database/ | Ordered migrations, permissions, indexes, and query diagnostics |
| shared/ | Public contracts, pure domain rules, validation, and public assets |
| scripts/, tests/, deployment/ | Reproducible builds, verification, release preparation, and operating instructions |

Keep the existing frontend/backend split and independent deployment packages. Keep WeChat DevTools opening the repository root. Update every consumer if a path changes. Preserve supported runtime versions, existing lockfiles, and module formats unless a specific change is justified.

- Keep page handlers and HTTP/cloud entry points thin. Separate rendering, use-case orchestration, pure decisions, persistence, and provider calls where they change independently. Start with the passenger and driver controllers, orders/service.js, staff mutations and large Vue views. Split only where responsibilities or tests become clearer.
- Keep one authoritative implementation per rule. Check parity between typed requests, server validation, stored records, and client presentation. Document intentional demo differences. Preserve stable error codes, payloads, routes, event bindings, and compatibility with installed clients.
- Use explicit types at boundaries, runtime validation for external inputs, consistent units, clear names, and focused functions. Follow the project's formatting and TypeScript/JSDoc conventions. Avoid circular imports, unchecked casts, broad suppressions, empty catches, speculative abstractions, and unnecessary dependencies.
- Edit canonical sources. Inspect scripts/sync-packages.cjs before touching generated copies. Preserve the staff API's own dispatch.js. Keep secrets, database helpers, and server-only dependencies out of clients. Test each package in isolation after a clean build.

## 3. Prove correctness across workflows

Create a coverage matrix linking each applicable case to an existing test, new test, or documented manual check. For each operation consider valid input, invalid or missing fields, wrong role or owner, stale state, boundaries, duplicate submission, timeout after commit, dependency failure, and recovery. Assert returned results, persisted state, visibility, and side effects. Use deterministic clocks, fixtures, and controlled concurrency.

| Area | Cases and invariants |
| --- | --- |
| Identity and accounts | First and returning sign-in, consent refusal and version changes, SMS resend limits, wrong or expired codes, duplicate phone binding, blocked users, role switching, logout, deletion during and after trips, phone reuse, and retained restrictions. |
| Driver onboarding | Applications, rejection and resubmission, approval races, vehicle edits, duplicate plates, document upload failures, ownership, expiry and renewal, profile updates, suspension, and reinstatement. |
| Location and eligibility | Permission denial and recovery, manual pickup, missing destination, invalid or stale GCJ-02 coordinates, geocoding and routing failure, overlapping areas, configured radius and 2,500 m cap. Test just inside, exactly on, and just outside each boundary. Exclude offline, paused, busy, stale, suspended, or otherwise ineligible drivers. |
| Dispatch | Nearby offers and assigned calls, no available driver, decline, reassignment, deadline races, duplicate create with the same request ID, simultaneous requests by one passenger, many drivers accepting one call, one driver accepting two calls, self-acceptance, cancellation versus acceptance, and competing expiry workers. Verify one valid winner, consistent reservations, and no orphan offers. |
| Order lifecycle | Derive a transition table for pending, accepted, arrived, riding, completed, cancelled, and expired. Test every allowed and forbidden transition per actor, optional arrival, repeated taps, cancellation reasons and limits, manual rebooking, staff intervention, app restart, and recovery after a lost response. |
| Metering and fares | Missing, duplicate, noisy and out-of-order GPS points, long stops, detours, duration, free wait, base distance, China-time night boundaries and midnight, rounding in integer fen, area overrides, driver extras, staff adjustments, invalid amounts, concurrent completion, and retry after settlement. Verify fare lines sum to the total and historical charges remain stable except for authorized adjustments. |
| Safety and privacy | Masked contact details, route visibility, shared trip token scope and lifetime, SOS, fatigue and risk alerts, navigation, notification refusal, audio and vibration. Stub phone calls, emergency actions, SMS, and paid providers. Never contact real users. |
| Service quality | Ratings, tags, complaints, appeals, resolution, score changes, counters, feedback, and history pagination. Verify ownership, duplicate prevention, ordering for equal timestamps, and exactly one intended effect per successful action. |
| Staff operations | Session expiry and revocation, section permissions, geographic scope, confirmations, dashboard, dispatch map, searches, filters, pagination, masked spreadsheet exports, announcements, rules, account actions, trip closure, audit history, and recovery. Recheck authorization on the server for each read and mutation. |
| Real time and lifecycle | Ticket expiry and reuse, disconnect, reconnect, network switch, delayed or duplicate events, gateway or Redis outage, polling fallback, app hide/show, background return, stale callbacks, timers, and listener cleanup. Reconcile against authoritative state without duplicate offers, alarms, or bookings. |
| UI and packaging | Loading, empty, error, offline, retry, permission recovery, long Chinese labels, small screens, safe areas, font scaling, contrast, night mode, disabled controls, and accessible feedback. Verify demo isolation, missing configuration, upgrade compatibility, and separate release artifacts. |

## 4. Measure and improve performance

Profile representative workloads before editing hot paths. Use identical fixtures, hardware, concurrency, warm-up, and sampling for before/after comparisons. Record workload sizes and run counts. Use latency percentiles only with adequate samples. Establish budgets from measured baselines and existing requirements. Report regressions and tradeoffs.

- **Mini Program** — Measure launch and page readiness, package bytes, setData frequency and payload size, map updates, location reports, requests per minute, and retained timers or listeners. Patch only changed fields, avoid redundant work, and discard stale responses. Preserve dispatch freshness and safety alerts.
- **Staff console** — Measure initial and per-route bundle size, list rendering, dashboard calls, and large exports. Investigate lazy loading, redundant fetches, server pagination, stale requests, and bounded memory.
- **APIs and PostgreSQL** — Measure query counts, handler latency, rows scanned, transaction duration, lock waits, pool saturation, and worker backlog. Inspect representative plans on disposable data. Address N+1 queries, unbounded reads, missing indexes, and inefficient geospatial filters where evidence supports changes. Verify results with and without PostGIS where supported.
- **Gateway and workers** — Measure connection growth, event fan-out, reconnect bursts, polling volume, retry counts, and cleanup. Bound queues, retries, and concurrency. Preserve timely delivery. Distinguish simulated contention results from deployed throughput, battery use, and cloud cost.

## 5. Protect data and simplify maintenance

- Keep PostgreSQL authoritative. Preserve transaction boundaries, unique constraints, consistent lock ordering, least-privilege roles, and atomic audit writes. Keep external effects outside retryable transactions. Make retry paths safe and verify rollback after partial failures.
- Preserve identity from trusted server context. Validate inputs, parameterize queries, enforce record ownership, limit sensitive fields in responses, and redact logs. Check that production rejects demo credentials and bypasses. Keep private configuration out of Git and release bundles. Add useful diagnostics for failures without exposing phones, location trails, documents, tokens, or SMS codes.
- Use new, backward-compatible migrations when needed. Test fresh install, upgrade from existing fixtures, mixed-version compatibility, backup restoration, and rollback or forward recovery on disposable databases. Preserve applied migration history.
- Remove dead code, unused dependencies, obsolete assets, duplicates, and stale documentation only after tracing imports, WXML bindings, app/page JSON, dynamic routes, WXSS URLs, themes, generated assets, cloud triggers, Docker, build scripts, tests, and release packaging. Record evidence for deletions. Retain uncertain items with an explanation. Preserve user files, local settings, and backups.

## 6. Verify and deliver

Use Node.js 24 and the repository's current CI commands. Install dependencies in a fresh isolated checkout or working copy when needed. Include the proposed changes in that copy. Keep private settings and existing developer installations intact.

```sh
npm ci
npm ci --prefix frontend/miniprogram
npm ci --prefix frontend/admin
npm ci --prefix backend/cloudfunctions/orders
npm ci --prefix backend/cloudfunctions/admin
npm ci --prefix backend/realtime
npm run verify
npm run build:wechat
npm run test:load
npm run test:postgres
git diff --check
```

Run focused tests after each change and full verification at the end. Use an isolated PostgreSQL 16 cluster. Exercise PostGIS and Redis where available. Follow docs/mini-program-ux.md and deployment/README.md for simulator, WeChat DevTools, and browser smoke checks. Use fixtures for release isolation. Run production preflight only with appropriate private configuration. Do not publish, invoke live integrations, or modify shared infrastructure.

Check that a second build is reproducible and produces no unexpected tracked changes. Review final Git status, including new files. Do not weaken tests, lint rules, CI checks, or type checks to obtain a pass. If a check is unavailable, report the precise blocker and continue all independent work.

Finish with a concise engineering report covering

1. Findings by severity with evidence, fixes, and remaining risks.
2. Final architecture, dependency direction, changed files, and justified deletions.
3. Coverage matrix with pass, fail, blocked, or untested status and test references.
4. Before/after performance table with units, sample sizes, deltas, and limitations.
5. Exact commands run, results, pre-existing failures, and remaining device or staging checks.
6. Any migration, rollout, monitoring, or rollback steps required by the changes.

Claim an improvement only when evidence supports it. State clearly what remains unverified.

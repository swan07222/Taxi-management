# 金达莱出行 deployment and acceptance checklist

This repository contains code and configuration templates. No remote changes occur during local verification. Use an isolated test environment for the first connected checks. Do not publish the simulator project directly.

## 1. WeChat and CloudBase

- Verify the existing AppID in project.config.json. Confirm the approved service category, the privacy guide for location and phone number, foreground location, place selection, and location update permissions. SMS binding uses the client's provider.
- Use two CloudBase environments: **dev** for testing and **prod** for release. Copy deployment.example.json to deployment.dev.local.json and deployment.prod.local.json. Build with `npm run package:wechat -- dev` or `npm run package:wechat -- prod`. Never point a test build at prod.
- Keep WeChat identity, scheduled functions and subscription messages in CloudBase. Configure private network access from both functions to PostgreSQL. Only the API functions access application tables. Keep database credentials out of both client packages.

### PostgreSQL and PostGIS

Provision a dedicated PostgreSQL 16 database per environment with PostGIS installed in public. Create separate non-owner login roles named jdl_orders, jdl_admin and jdl_live with CONNECT on this database. Use unique credentials for each. If environments share a cluster, customize these role names in the grants file to isolate each environment. Run these migrations once in order using a migration role. Configure psql through the usual PG environment or service file. Check the selected host and database before running.

~~~sh
psql -X -v ON_ERROR_STOP=1 -f backend/database/001_postgresql.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/002_postgis.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/003_permissions.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/004_pickup_events.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/005_sms_limits.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/006_operations.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/007_driver_documents.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/008_driver_breaks.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/009_trips_and_service.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/010_trip_metering.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/011_dispatch_fixes.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/012_staff_scope.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/013_review_fixes.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/014_alert_response.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/015_sos_delivery.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/016_review_safeguards.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/017_recording_bindings.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/018_upload_confirmations.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/019_recording_privacy.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/020_assignment_wakeups.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/021_shared_rate_limits.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/022_key_areas.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/023_driver_blocks.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/024_feed_posts.sql
psql -X -v ON_ERROR_STOP=1 -f backend/database/025_account_erasure.sql
~~~

Apply all outstanding migrations through 025 in numeric order. A database at 019 needs 020, 021, 022, 023, 024 and 025. Migration 021 adds the shared map lookup limits; deploy the orders function only after it. Migration 022 records the key area of a call separately from its city; deploy both functions only after it. Calls, tickets and alerts created before it keep the key area as their only area and are not rewritten. Migration 023 adds the passenger driver blacklist (`driverBlocks`); deploy the orders and admin functions only after it. Migration 024 adds the 动态 feed (`feedPosts`); deploy the orders and admin functions only after it. Migration 025 lets the orders timer prune map lookup limits, and erases posts left by drivers who already deleted their account; deploy the orders function only after it. Take an encrypted backup, finish queued maintenance jobs and pause application traffic, timers and the worker. Apply the migrations as owner. Migration 016 moves the job queue and deletion history into `jdl_control`, so older workers and APIs are incompatible. Deploy the rebuilt worker, both functions, the console and the updated Mini Program together. Refresh open console tabs. Older forms must reload before submitting reviews or reassignments, and older Mini Programs must update before uploading documents. Confirm an older SOS is readable and retries with one incident ID produce one alert before reopening traffic.

**Recording privacy.** Migration 019 detaches recordings and clears their URLs for trips with no passenger, including trips anonymized before the upgrade. Verify the affected rows against the backup before migration. The same cleanup runs when a passenger account is erased. The provider controls its own audio retention. Check that separately. The orders timer clears expired masked numbers and binding IDs in batches. Bindings without a known expiry cannot authorize new audio.

**Cloud storage migration.** Set `PAPER_STORAGE_ROOT` to the exact prefix of a file ID for this environment. Enforce private reads and create-only client uploads under `papers/`. Prevent clients from replacing or deleting existing objects. Test these rules with two independent identities. The orders function allocates an unpredictable file ID per account and photo kind. Unsubmitted reservations expire after 24 hours. The timer retries cleanup of superseded, rejected and detached files. Monitor `deletion.files_pending` and the oldest due `jdl.uploads."cleanupAt"`. Reconcile missing objects with server-side storage inventory before clearing a failed cleanup.

Migration 018 records upload confirmations separately from reservations. The orders service requests a temporary URL for each owned file and reads the first byte over HTTPS before committing the submission. Allow direct requests to the storage host. Check that an empty or missing object cannot be submitted and that a completed upload works. Staff review requires a confirmation for each submitted photo.

Before cutover, reconcile legacy avatars, approved photos and pending changes with trusted storage metadata. For each verified file, insert its exact file ID as `jdl.uploads._id`, its uploader OpenID as `owner`, the matching document key or `avatar` as `kind`, and the upload timestamp in milliseconds as `"createdAt"`. Leave `"cleanupAt"` null for live files. For each independently verified nonempty object, record the same file ID in `jdl."confirmedUploads"._id` with the verification time in milliseconds as `"confirmedAt"`. Never backfill from reservations alone. Reject and request resubmission of pending documents whose content at submission cannot be established. Resolve conflicting owners and verify the bucket independently. IDs without verified ownership stay hidden and cannot authorize privileged file deletion. Ask affected drivers to resubmit if ownership cannot be established. Inventory older unreferenced objects separately.

Migration 014 introduced claim and resolution. Deploy the console with the admin function because closing an alert now requires an explicit claim and resolution. Refresh open console tabs. Ensure at least one on-duty role has platform-wide scope and both `alerts` and `sensitive`. An SOS without an area goes to the platform-wide queue. Only staff with both permissions can reveal the callback number and coordinates, and each reveal creates an audit entry.

For live console alerts, configure the admin function with the same server-only `REALTIME_SECRET` as the live gateway and orders function. Set `VITE_ADMIN_REALTIME_URL` to the gateway's public `wss://` URL ending in `/live` when building the console. Permit this origin in the site's connect policy. Forward the WebSocket protocol header through the proxy and exclude it from logs because it carries a short-lived, single-use ticket. The gateway sends a change signal. The console reads the queue again through its authenticated API. With push disabled, disconnected or beyond the gateway limit of 30 area channels, the console still polls every five seconds while running. Browser background throttling can delay updates.

Version 009 adds the 行程中 (riding) order status, metered trips and fares, ratings, tickets (complaints, appeals, fare disputes), risk alerts, areas and common pickup points, announcements targeting, the data dictionary, app versions, the blacklist, call recordings, maintenance jobs, staff roles and the staff login history. It is additive. Apply it, then deploy both functions and the console together: older clients cannot board a passenger, and the new driver app needs `board` before `complete`. Roles now live in `jdl."staffRoles"`. The migration seeds the four built-in roles with their old scope plus the new screens. Owners edit roles in 账号与角色. A role made of console sections can also be limited to areas, which limits the orders and drivers that role sees.

Versions 010 to 012 are additive and run as the schema owner after 009, in order. Apply them before deploying the matching functions and console; the previous functions ignore the new columns.

- 010 adds `orders."fareRule"` (the fare rule in force at booking) and `orders."tripMeters"` (the running distance). New trips are priced by the saved rule; older orders keep NULL and are priced by today's rules and their recorded route, as before. Staff closing an overdue trip use the same rule, distance and speed cap.
- 011 adds `orders."assignCheckedAt"` and a partial index on the assigned driver, for assignment dispatch.
- 012 adds `"areaId"` to tickets and alerts, backfills it from the order (else the driver) and indexes it, so area-limited roles see only their own. The orders function now writes the area itself; the insert trigger in 012 is a backstop for rows written without it. The backfill updates every ticket and alert once: run it outside peak hours on a large table.

The first file creates the jdl schema and default 2,500 metre, 300 second settings. The second adds the production spatial indexes. Both preserve GCJ-02 coordinates in longitude, latitude order. PostGIS filters candidates and the server uses the same spherical distance as the acceptance check. In staging set PG_POSTGIS=true. APP_ENV=prod always enables PostGIS. A local base-only test uses the native PostgreSQL point index.

The third file grants the functions access to the required tables. The live gateway uses a dedicated connection for LISTEN with no access to application tables. Revoke schema creation privileges from runtime roles. Keep PostgreSQL private. Enable encrypted backups, point-in-time recovery and periodic restore drills.

Before applying 006, check for shared plates. The index reserves a normalized plate for one active or disabled driver. Pending applications can share a plate until approval. If drivers take separate shifts in the same vehicle, resolve the fleet policy before applying this migration. The migration fails atomically on a conflict and never discards records.

~~~sql
SELECT upper(regexp_replace(plate,'[[:space:]·]','','g')) AS normalized_plate,count(*)
FROM jdl.drivers WHERE status IN ('active','disabled')
GROUP BY 1 HAVING count(*)>1;
~~~

Version 006 gives all existing and new staff dashboard-only access by default. Set each authorized administrator’s "staffRole" as the provisioning role before switching over the console and API together. Use a parameterized update keyed by staff ID and explicitly grant owner access to the designated platform administrator. Increment "sessionVersion" on role changes to revoke existing logins. Ordinary staff cannot change roles through the website.

| staffRole | Scope |
| --- | --- |
| viewer | Aggregate dashboard |
| support | Dashboard, masked passenger and order records, feedback |
| operations | Dashboard, orders, feedback, dispatcher, driver review and management, masked exports |
| owner | All of the above, passenger status, settings and audit history |

Resolving an abandoned pickup also requires "canResolveOrders". Record a reason when suspending a driver or passenger. A suspension cannot interrupt an active pickup.

Apply only the outstanding numbered migrations before updating the functions. Version 004 adds pickup status events. Version 005 adds the phone resend timestamp, daily SMS budget table and challenge expiry index. Both are additive. If the new application needs to roll back, leave these objects intact and redeploy the previous compatible artifacts. The previous version cannot enforce the new SMS budget. Keep the provider spending cap enabled. Older clients can continue polling. On a new installation, open 平台设置 and save the operating city before accepting bookings.

- As the provisioning role, populate jdl.admins with a unique _id, a username and a bcrypt passwordHash generated locally using a trusted password tool. Use a private password of at most 72 UTF-8 bytes. Never place a cleartext password in the database or client build. Use a dedicated server-only random signing key and configure gateway login throttling.

## 2. Cloud functions

Use [.env.example](../.env.example) as a reference when provisioning the variables below. Build with `npm run build` before deployment. Deploy `backend/cloudfunctions/orders/` and `backend/cloudfunctions/admin/` from the built workspace with their pinned package locks and cloud dependency installation. Include each package's generated `shared/` folder. Git excludes those copies. Workspaces built before this layout can delete the old copies beside `index.js` (such as `fare.js` and `postgres.cjs`). Use a Node runtime with fetch, URL.canParse and AbortSignal.timeout (Node 20 or newer). Configure the orders timer, OpenAPI permissions and the 20-second timeout from backend/cloudfunctions/orders/config.json. The platform default of 3 seconds is shorter than a locked retry, a provider call or the timer's batch work, so confirm the timeout in the console after deployment. backend/cloudfunctions/admin/config.json gives the admin function the same 20 seconds. Apply migration 020 before deploying the gateway and functions. It is additive and adds the assignment wakeups and two indexes. Deploy the gateway before or with migration 020. Do not expose orders as an anonymous HTTP service.

| Function | Environment variable | Purpose |
| --- | --- | --- |
| orders, admin, realtime | DATABASE_URL | Service-specific postgresql://user:password@host:5432/database without URL options. Encode credentials. Remote connections verify TLS. Use PG_CA_PEM for a private CA. |
| orders, admin, realtime | PG_POOL_MAX | Optional positive integer per instance. Defaults to 4. Budget across all function instances and leave room for maintenance and a dedicated LISTEN session per gateway replica. Keep the gateway on a session connection if the functions use transaction pooling. |
| orders, realtime, admin (live SOS) | REALTIME_SECRET | Shared random key of at least 32 bytes, independent of SMS and staff keys. |
| realtime | REDIS_URL | Private rediss:// URL with credentials. Only used to expire spent ticket IDs. |
| realtime | APP_ENV, PORT | Set prod and the internal HTTP port, default 8080. |
| orders | APP_ENV | Set `prod` for public release. Only `dev` allows the development SMS provider. Use `review` only in isolated reviewer environments. |
| orders | TERMS_VERSION | Match the client’s termsVersion for the approved agreement and privacy policy. Change the version whenever either document changes. |
| orders | SMS_DAILY_LIMIT | Optional whole number of provider attempts across all accounts per Beijing calendar day. Choose a value from the provider budget and expected registrations. Failed sends count because delivery may be uncertain. Unset leaves only the per-user and per-phone limits. |
| orders | SMS_PROVIDER | Choose `tencent` for Tencent Cloud SMS, `gateway` for a compatible HTTPS service or `dev` for local logging in development only. |
| orders | SMS_SECRET_ID, SMS_SECRET_KEY | With `tencent`: API credentials of a CAM sub-user limited to SMS. Never use the main account's key. Store as cloud function secrets. |
| orders | SMS_SDK_APP_ID, SMS_SIGN_NAME, SMS_TEMPLATE_ID | With `tencent`: the SMS application ID, the approved signature text (not its ID) and the approved mainland verification template ID. The template must have exactly one variable, the code. State the five-minute expiry as fixed text. |
| orders | SMS_REGION | With `tencent`: optional API region, default `ap-guangzhou`. |
| orders | SMS_GATEWAY_URL | With `gateway`: HTTPS endpoint accepting a JSON POST with string fields `phone` and `code`. It must respond within five seconds with HTTP 2xx and `{"accepted":true}` after accepting delivery. Redirects are refused. |
| orders | SMS_GATEWAY_TOKEN | With `gateway`: bearer token for that service. Store as a cloud function secret. |
| orders | SMS_CODE_SECRET | Random secret of at least 16 bytes. Codes are stored only as HMAC hashes. |
| orders | TEST_PHONE, TEST_CODE | Shared verification is blocked for production and unspecified environments. In `review` both values must be set. Only `dev` has sample defaults. Set TEST_PHONE to off to disable. |
| orders | TENCENT_MAP_KEY | Server-side Tencent reverse geocoding. Confirm authorization and quota first. Without it, select a named pickup manually. |
| orders | ACCEPT_TEMPLATE_ID | Same approved one-time subscription template ID as the Mini Program. |
| orders | ACCEPT_TEMPLATE_FIELDS | JSON mapping approved template field IDs to the values name, plate, pickup, status or phone. For example, use `{"thing1":"plate"}` only if that field actually represents the vehicle plate. |
| admin | ADMIN_ORIGIN | Exact HTTPS console origin including scheme and host, without a trailing slash. |
| admin | ADMIN_TOKEN_SECRET | Independent random signing secret of at least 32 bytes, provisioned only in the function. |
| admin | DRIVER_REVIEW_TEMPLATE_ID, DRIVER_REVIEW_TEMPLATE_FIELDS | Optional review result message. The ID must equal the Mini Program's reviewTemplateId. |
| orders | PAPER_STORAGE_ROOT | Exact CloudBase file ID prefix such as `cloud://environment.bucket`. The environment must match the Mini Program. |
| orders | PRIVACY_NUMBER_URL, PRIVACY_NUMBER_TOKEN, PRIVACY_REVOKE_URL | Configure all three for masked calling. HTTPS POST uses a Bearer token. Bind accepts `{orderId,a,b,expireMinutes}` with a unique order, assignment and claim key in `orderId`, and returns `{number,bindingId}` within four seconds. The binding ID must be a unique string of 1–100 characters outside the reserved `claim:` prefix. Revoke accepts `{bindingId}` and returns 2xx or 404 for an absent binding. Enforce provider expiry after 120 minutes. The timer retries retired bindings until expiry. Monitor `revocationFailures`. Without masked calling, calls use the real number. |
| admin | PRIVACY_CALLBACK_TOKEN | Optional, at least 32 bytes. The provider posts call records to the admin gateway path ending in `/call-record` with header `x-callback-token` and body `{"callId","bindingId","url","seconds"}` (HTTPS recording URL). The callback window ends 24 hours after the original binding expiry, including for revoked or replaced numbers. Passenger erasure ends it immediately. A retry outside the window can update the duration but cannot attach or replace audio. A call ID already linked to a different known order returns HTTP 409 without changing the recording. Staff with the 行程轨迹与录音 permission hear them in the order detail. |
| maintenance worker | MAINTENANCE_DATABASE_URL, BACKUP_DIR, PG_BIN | For `scripts/maintenance-worker.cjs` on a private host with pg_dump and pg_restore: it runs backups and restores that owners request in 系统设置 · 备份与恢复. Use a role that owns the jdl schema. Run it under a service manager, or with `--once` from a scheduler. Keep BACKUP_DIR on encrypted storage. A restore replaces the whole jdl schema with the chosen backup. |

Use HTTPS gateway proxy integration for admin, passing the request body, Origin, Authorization and HTTP method. Permit POST and OPTIONS for the selected console origin. Restrict admin cloud invocation to the gateway. Verify preflight and successful and rejected sign-ins. A signed session expires after two hours. While the console is open, accounts with the 异常提醒 permission renew it automatically, up to twelve hours after signing in. If a session ends anyway, the console returns to the sign-in page with a warning. A notification failure does not undo an accepted pickup. Check function logs for failed sends. The minute timer expires calls in atomic batches of 250. It stops starting new batches after eight seconds or 40 batches. Busy rows and conflicting reservations remain for a subsequent check. A failed batch can fall back to per-order processing. Check sweep fields **checked**, **remaining**, **failed** and **cleanupFailed**. Investigate a sustained backlog with the consistency check below. Each sweep also clears up to 1,000 expired SMS challenges while retaining quota counters. Measure backlog and function duration under peak traffic in staging. The timer also resumes up to five interrupted account deletions, processing up to 40 linked records per account per tick.

### Live updates and capacity

Run npm ci --prefix backend/realtime and npm run build from the repository root. Deploy the backend/realtime directory using its Dockerfile or npm start in that directory. Route wss://your-host/live through a TLS proxy with Upgrade and Authorization forwarding and an idle timeout above 60 seconds. Register the socket domain in WeChat. Set realtimeUrl to that URL in each release configuration. Rate limit handshakes and redact Authorization at the proxy. Configure restart on exit. Use /alive for process liveness and /health for readiness. A Redis outage makes readiness return 503 and prevents new connections. Existing sockets can continue receiving updates. A failed PostgreSQL listener check closes the gateway so clients switch to polling. Nearby driver signals are combined over 1 s. Individual pickup events are forwarded immediately. Each replica uses a dedicated PostgreSQL session for LISTEN, so its connection must bypass transaction pooling. Size the API pooler using PG_POOL_MAX per warm function instance and cap function concurrency against measured capacity.

Only an authorized active order read or nearby search can issue a ten-minute ticket. The gateway checks the signature and reserves the unique ticket ID in Redis until expiry. New connections fall back to polling if the ticket cache is offline. PostgreSQL sends a change signal after committing an offer insertion, removal or pickup status change. Clients re-read details through the authenticated API. Stop the gateway during a test and verify both polling and recovery. Measure latency, lock waits, CPU, pool wait time, dispatch search plans and timer backlog under representative traffic before choosing replica limits.

### Operational checks

- Alert on repeated **postgres.overloaded** events. Each API pool bounds its waiting queue at the greater of 64 or eight times PG_POOL_MAX. Check query latency, lock waits and total connections across replicas before increasing the pool size.
- Alert on **expiry.batch_failed**, a missed timer, persistent **remaining**, notification failures or readiness failures. Check console freshness before acting on counts. The dashboard refreshes every 30 seconds while visible. Its acceptance rate measures today's calls that received an acceptance, including those later cancelled. Waiting counts include unexpired calls made before midnight.
- Schedule encrypted managed backups and point-in-time recovery in each production database environment. Restore a snapshot to an isolated database before cutover and periodically thereafter. Keep SMS, notifications and public traffic disabled there. Run **psql -X -v ON_ERROR_STOP=1 -f backend/database/check_dispatch.sql** with a maintenance role that can read all the dispatch tables. Expect zero in every column. Investigate any mismatched passenger, driver, presence or offer links before opening writes. The check returns counts only and never modifies records.
- Keep an independent, encrypted, current backup of `jdl_control`. The worker backs up only `jdl`. Run one worker instance with ownership of both schemas. For a restore, isolate the target and stop writers, public reads and timers before the worker processes the job. Recover the latest control records before restoring application data. For pre-019 archives, restore in isolation first, migrate, reconcile deletion history with the latest control records using the greatest request timestamp per identity, then create a compatible schema archive. The worker also refuses an archive that lacks a table of the current schema, such as one taken before 023 or 024. After restoring an archive taken at 024, run 025 again: the archive also restores the older table grants.
- A failed restore can leave a replaced application schema. Keep traffic disabled until deletion replay succeeds. Resolve restored bookings for `erase_pending` users, run the orders sweep in isolation and verify both `erase_pending` and `deleting` counts are zero. Check that any remaining accounts with a deletion request predate it only if they are erased restriction markers. Verify `check_dispatch.sql` and reconcile provider bindings and file cleanup before cutover.
- The local PostgreSQL test exercises pg_dump and pg_restore against temporary fixture data. Only an isolated restore from the actual backup service verifies the deployed recovery process.

### Cutover and rollback

1. For a fresh environment, initialize the schema above. For an existing installation, first take a consistent encrypted export and preserve the matching code, configuration and indexes. The SQL files create a new schema and do not import legacy data.
2. Rehearse the conversion in isolation. Preserve IDs, verified bindings, consent versions, timestamps and history. Transform geographic points to longitude first, normalize empty references to SQL NULL, and reconcile duplicates before enabling writes. Do not copy live SMS challenges. Rotate staff sessions. Compare counts and ownership links and rehearse recovery.
3. Pause new calls, let pending calls expire and resolve assigned pickups before switching writers. Import the final reconciled snapshot in a transaction, then deploy both functions, the gateway, staff console and Mini Program together. Require drivers to report fresh positions. Disable legacy direct reads and writes. Avoid concurrent writes to both databases.
4. Check live authentication, geospatial search, dispatch, replay of lost replies, notifications, export and cancellation. If a rollback is needed, pause writes, reconcile any new orders and restore the matched deployment and data. Keep the original backup until reconciliation is complete.
5. Set **canResolveOrders** to true only on staff accounts authorized to resolve abandoned pickups. Accepted or arrived orders are flagged after 30 minutes in that state. Verify both parties first. Resolution checks the current state, releases both reservations, stops queued notifications and logs the internal reason atomically. No automatic cancellation occurs.
6. Monitor overdue pickups, expiry and notification backlog in the dashboard. Aggregate numbers are cached for up to ten seconds per warm instance. Alert on sustained backlog, slow calls and timer errors. Verify representative devices, provider delivery and network transitions with separate test accounts.

### Recovery and access checks

The acceptance transaction records a pending notification for subscribed orders when a template is configured. The timer retries up to 50 due notifications per tick in groups of five. Each attempt reserves delivery for 90 seconds. Retries stop after three attempts, five minutes, or a change of trip status. Check the notificationsChecked and notificationFailures counters and the notify.failed logs. Delivery can repeat if the provider accepts a message and its acknowledgment is lost. The order record remains authoritative.

Set an admin account's status to disabled to reject new logins and existing sessions. Increment its numeric sessionVersion when changing a password or revoking earlier sessions, including before re-enabling an account. Older records without these fields default to active and version zero. Confirm a revoked session gets HTTP 401 on reads and writes.

For the first test, confirm that the gateway passes the original origin and authorization headers. Confirm that a timer invocation supplies Type equal to Timer and TriggerName equal to expireOrders. Never expose the cleanup handler as a second HTTP endpoint.

Every request writes one JSON log line with `requestId`, `action`, a hashed actor, `ms`, `ok` and an error `code`. Errors shown in the app include the same request ID, so a user's screenshot leads straight to the log line. In the CloudBase console, add an alarm on the orders function's error rate and on any `"code":"INTERNAL"` log lines.

The service limits feedback to five submissions per account in a rolling minute. It also allows 6 calls an hour per passenger, 3 passenger cancellations in 30 minutes, and 60 seconds between SMS requests for the same phone or WeChat account, 5 minutes to expire and 5 wrong tries. Each user and each phone can receive at most 10 SMS codes a day.

### Offline production check

The optional one-time driver alert is disabled when driverTemplateId is empty. To test it, configure a separate approved subscription template with one text field. Set DRIVER_TEMPLATE_ID to the same value and DRIVER_TEMPLATE_FIELD to its thing field, for example thing1. The driver can opt in once while listening. For up to one hour the next qualifying request can notify up to five subscribed drivers within the configured radius in grab mode. In assignment mode, each new automatic offer checks only its assigned driver after commit, including handoffs and retries. A fresh presence report within 60 seconds is required. A consumed subscription, failed send or expired location can mean no alert. The message contains no pickup address or passenger details.

To tell applicants the review result, set reviewTemplateId in the release configuration to an approved one-time template and DRIVER_REVIEW_TEMPLATE_ID on the admin function to the same value. DRIVER_REVIEW_TEMPLATE_FIELDS maps its fields to result or reason, for example `{"phrase1":"result","thing2":"reason"}`. The applicant is asked for permission when submitting the form. The admin function needs the subscribeMessage.send OpenAPI permission from its config.json.

Keep background disabled unless approved for this Mini Program. If enabled, disclose location use before testing. Verify consent, denial, foreground return, locked screens, loss of signal and stopping duty on physical Android and iOS devices. Check that hidden-page reporting stops after the subscription is consumed or expires, and that during a booking it continues while the driver is on another page or WeChat is in the background, then stops once the booking ends. Test a second booking without resubscribing. Confirm a booking succeeds even if WeChat delivery fails.

Run **npm run check:production** in a protected build environment with deployment.prod.local.json and the production environment variables from the table above. The check compares versions and templates, rejects development SMS and configured test credentials and validates the local configuration without contacting services or displaying secrets. It cannot confirm deployment, delivery, provider compatibility, database permissions, backups, or actual device behavior. Never put cloud secrets into the client JSON.

### External services that stay off until configured

- Spoken new-call alerts use the WeChat 同声传译 plugin (WechatSI). Add the plugin to the Mini Program in the WeChat console, declare it in app.json `plugins`, then set `voice: true` in frontend/miniprogram/config.ts. Until then drivers hear a chime.
- Road routes and rerouting use the Tencent WebService direction API through TENCENT_MAP_KEY (driving route). Without the key, the trip map draws a straight line. 导航方式 in the driver settings chooses between the WeChat map (which offers installed navigation apps) and the in-app route.
- Face checks are recorded by staff in the driver review dialog. An automated face-verification provider is not connected.
- Call recordings exist only when a masked-number provider is configured and posts call records.
- Confirming SOS immediately sends the trip and any recent position. Only the explicit call option opens the dialer. One later GPS fix may update an unresolved incident, even after a claim. WeChat suspension can prevent this update. The demo never sends or dials.
- In staging, use synthetic accounts and a stub dialer. Check that repeated delivery creates one incident, that updated coordinates require another audited reveal, and that a GPS update causes no second alarm. Repeat with sockets disconnected. Verify regional counts against scoped SQL and check mixed dispatch modes near area boundaries. Monitor counts of failed sends, duplicate incidents, late fixes and unassigned orders without logging caller identifiers or coordinates.
- 异常提醒 come from the orders service itself: long stops and fatigue from the driver's location reports, detours (actual distance well over the estimate) and fare extras at drop-off, frequent driver cancellations at cancel time, and SOS. Thresholds are in backend/cloudfunctions/orders/shared/areas.js.

## 3. Mini Program packaging

Copy deployment.example.json to deployment.local.json. Enter the approved public settings only. Set `agreement` and `privacyPolicy` to the full client-approved plain texts. Set `termsVersion` to the version of that pair, matching `TERMS_VERSION` on the server. Enter the environment ID and template ID. The default is foreground location. Enable background declarations only if approved. The driver should still keep the Mini Program visible to receive new calls. The foreground workflow never assumes background execution.

Spoken call alerts are off by default (`"voice": false`). To turn them on, first add the free plugin 微信同声传译 (AppID wx069ba97219f66d99) in the Mini Program backend under 设置 → 第三方设置 → 插件管理, then set `"voice": true`. The release build adds the plugin to app.json. Without the plugin in the backend, the build fails to compile. Drivers always get vibration and the chime, even if speech fails. The plugin allows 100 speech requests a minute and 20,000 a day.

Run `npm run package:wechat`. It creates a new timestamped release directory, type-checks its client sources, and checks the uncompressed source footprint. Open the generated project in Developer Tools. Confirm the final compiled main package is below 2 MB. Verify the app name and icon in the WeChat account separately. The image in the header is the supplied 132 × 132 PNG. The account icon and public name are managed outside the source code.

## 4. Staff site

Set VITE_ADMIN_ENDPOINT to the deployed HTTPS admin endpoint in frontend/admin/.env.local, then run `npm --prefix frontend/admin run build`. Deploy frontend/admin/dist to the configured static site with its own approved domain. Keep passwords, server map keys and signing secrets out of Vite variables. Verify that the deployed origin matches ADMIN_ORIGIN exactly. Staff cannot create users or drivers. A driver signs in to the mini program, verifies a phone, then submits 我的 → 申请成为司机. Staff approve or reject (with a reason) under 司机审核. Staff can edit the name, plate and vehicle model, but the phone always comes from a verified binding.

The staff dispatch screen refreshes every 15 seconds while open. For the optional street layer, set VITE_TENCENT_MAP_KEY to a separate browser key restricted to the staff site's origin before building the console. Keep the server key private. Without the browser key the view shows a labeled north-up diagram of relative positions. The dispatch API returns at most 99 recently reporting vehicles and 99 active calls and flags truncation. A vehicle silent for more than 60 seconds appears in the disconnected list for up to ten minutes since its last report, without stale coordinates. Validate markers, filtering and failed refresh recovery with the staging account.

## 5. Connected acceptance

- Keep the dispatch radius between 1 and 2500 metres. Existing higher settings are capped for lookup and acceptance. Save the desired value in 平台设置.
- Try the optional pickup picker before login, then bind a number and verify the selected pickup survives. Try an app restart with an active order.
- Check automatic night mode in 我的 → 设置 on the driver side. It runs from 19:00 to 06:00 in the phone's time zone. Manual day or night selection cancels the schedule.
- Before a public release, back up data and index definitions and rehearse recovery into an isolated environment. Verify active order reservations, driver status, phone bindings and audit logs after restoration.

- Use separate WeChat test identities. Check privacy consent, refusal, SMS binding (resend wait, wrong code, expiry, one phone per WeChat account), subsequent login, the driver application with approval and rejection, and passenger-only restrictions.
- Account deletion (我的 → 注销账号): refused during an active trip; afterwards the phone is free to bind again, the order rows keep no phone, and a banned account stays banned. Turn location permission off and check the 打开定位设置 screens on both sides; turn the network off and on and check that the app recovers by itself.
- Test a manual pickup away from the device and a destination-free call. Test inside and outside 2,500 metres. Verify that offline, stale, disabled and busy drivers are excluded.
- Race two drivers for one pending order. Race two calls for one driver. Check the database reservations, cancellation at acceptance, server expiry at five minutes and recovery after a dropped connection.
- On separate phones, disconnect during sign-in and while listening. Confirm that alerts stop, a stale offer cannot reappear, and both pages recover on reconnect without submitting a second order. Switch from Wi-Fi to mobile data, return from navigation and lock/unlock the driver phone. Verify both parties see arrival, boarding and cancellation with the gateway running and using fallback polling. Background alerts are not guaranteed.
- Verify WebSocket delivery and fallback polling, contact visibility, subscription denial and delivery, cancellation reasons, physical-device audio and vibration, navigation handoff and boarding. Never place a test emergency call.
- Check the admin dashboard, list masking, filtered workbook, order detail timestamps, settings, logs and rejected unauthenticated requests on the actual HTTP gateway.
- Have the client review the trial build before replacing the existing release. Retain the previous version until the new service is verified.

## 6. Local checks and their limits

After cloning [Taxi-management](https://github.com/swan07222/Taxi-management), run `git config core.hooksPath .githooks` once. The pre-commit hook runs `npm run verify` and stops the commit if verification fails. The GitHub Actions workflow also checks PostgreSQL, PostGIS and Redis.

Run **npm run test:postgres** for a temporary PostgreSQL integration test. CI runs the same workflow on a disposable PostGIS database with Redis. Run **npm run verify** to build, run the offline suite, type-check the cloud functions (JSDoc `checkJs`, not a full TypeScript conversion), and build the staff site. The identity integration test sends two distinct identities through the actual request handlers with an in-memory repository and simulated WeChat APIs. The transaction tests simulate write conflicts. These checks cannot establish the behavior of a deployed database, physical GPS or WeChat account approvals.

The optional browser test uses a test-only build with network interception. Make Playwright available to Node and set CHROME_PATH to a local Chrome executable if the bundled browser is unavailable. Run the following in a fresh PowerShell session at the project root. Keep the fixture build separate from frontend/admin/dist.

```powershell
$env:VITE_ADMIN_ENDPOINT = 'https://fixture.test/api'
npm.cmd --prefix frontend/admin run build -- --outDir ../../.test-build/admin
node scripts/admin-smoke.cjs
node scripts/admin-ux.cjs
Remove-Item Env:VITE_ADMIN_ENDPOINT
```

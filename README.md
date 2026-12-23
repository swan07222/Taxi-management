# 金达莱出行 (Taxi-management)

A native WeChat Mini Program for calling a taxi. One AppID serves passengers and drivers. The staff console runs separately. A booking runs from the call through pickup, the metered ride and drop-off, with fare calculation, safety alerts and service quality. There is no payment integration or legacy backend dependency; the fare is calculated and recorded, not collected.

## Run locally

For a fresh checkout, run these commands from the repository root with Node.js 24.

```sh
npm ci
npm ci --prefix frontend/miniprogram
npm run build:wechat
```

Open the repository root in WeChat Developer Tools. [project.config.json](project.config.json) selects the mobile client and the cloud functions. Reopen the project after migrating from the previous layout. The checked-in configuration uses local sample accounts and trips in the development environment, around the device's real position. Allow location access when asked. No cloud account or phone call is required for this walkthrough. For real addresses and road routes in Developer Tools, set `TENCENT_MAP_KEY` in the terminal and run `npm run map:helper`. The helper listens on this computer only. Turn off domain checking in the project's local settings to reach it.

1. Sign in with a test mobile number, accept the terms, request the demo SMS code and enter `123456`. This local build does not send a text message.
2. Select a pickup, optionally select a destination, then tap 一键叫车. Use the 司机端 shortcut to view the same request in the demo driver role.
3. Tap 开始接单. Accept the call with 抢单, optionally notify the passenger with 已到达, then confirm 乘客已上车. Switch back to 乘客端 and check 我的 → 我的行程.
4. Exercise cancellation, expiry and manual rebooking. 我的 → 重置演示数据 clears the simulator's sample records.

Drivers can opt into scheduled night mode in 我的 → 设置. In the staff console, 实时调度 shows recent vehicle and request locations with a labeled diagram when no browser map key is configured. The server limits the configurable dispatch radius to 2.5 km. WeChat identifies users and SMS verifies their phone. Spoken alerts require a configured plugin.

See the [design review](docs/mini-program-ux.md) for the offline simulator test and visual checks.

Two demo roles share local storage on one simulator. Phone calls, navigation and SOS are intercepted. For independent phones or simulator identities, use a configured test environment as described in the [deployment guide](deployment/README.md). No cloud environment or public release has been changed by building this repository.

## Reproducible build

Use Node.js 24 and npm to match CI. For Node.js 22, use 22.13 or later to satisfy ESLint. The test command enables native TypeScript imports for the console formatter tests. Run from the project root. Each deployment has its own lockfile.

```sh
npm ci
npm ci --prefix frontend/miniprogram
npm ci --prefix backend/cloudfunctions/orders
npm ci --prefix backend/cloudfunctions/admin
npm ci --prefix frontend/admin
npm ci --prefix backend/realtime
npm run verify
```

Verification checks formatting and lint, packages TDesign, compiles the Mini Program and shared code, runs local tests including release isolation, checks the cloud functions and gateway, then builds the Vue console. Use WeChat Developer Tools to compile the native UI. Its Build npm command can also prepare the Mini Program dependencies. The staff application runs with `npm --prefix frontend/admin run dev` once its endpoint is configured. It deliberately has no default administrator credentials.

## Development workflow

| Command | Purpose |
| --- | --- |
| `npm run format:check` / `npm run format` | Check or apply Prettier to authored JS, TypeScript and Vue files. |
| `npm run lint` | Run ESLint on JS and TypeScript, including the Mini Program pages and components. |
| `npm run build:wechat` | Prepare TDesign, synchronize shared modules and assets, and compile the client. |
| `npm run icons` | Regenerate SVG files after editing the icon variants or artwork. |
| `npm test` | Compile, synchronize the deployment copies and run the Node test suite. |
| `npm run check:server` | Check JavaScript using TypeScript and JSDoc. |
| `npm --prefix frontend/admin run build` | Type-check Vue and build the static console in `frontend/admin/dist`. |
| `npm run check:production` | Validate production configuration offline. Requires private settings. |

Use [the environment template](.env.example) as a variable inventory. Configure each process separately as described in the [deployment guide](deployment/README.md). Server processes read environment variables directly. Only public browser settings belong in `frontend/admin/.env.local`. Keep approved Mini Program release inputs in ignored `deployment.<env>.local.json` files, based on [the public template](deployment.example.json).

### Source ownership

- Edit [order types](shared/contracts/orders.ts), [dispatch rules](shared/domain/dispatch.ts), [driver application validation](shared/domain/vehicle.ts) and [branding](shared/assets/) in `shared/`. The admin site serves the artwork through Vite. Only public images belong in that folder.
- Server-only contracts, counters, order records and [PostgreSQL queries](backend/common/postgres/) live under `backend/common/`. Keep migrations in [backend/database](backend/database/).
- After changing shared code or assets, run `npm run build`. The [package sync script](scripts/sync-packages.cjs) writes the files needed by each independent deployment into its own `shared/` folder. Git ignores these copies. Deploy the prepared folders after building. A fresh checkout needs this step before DevTools, cloud deployment or a gateway Docker build.
- Use two spaces, single quotes and no semicolons. Keep native event handlers thin and update presenters separately from controllers. Use stable error codes for client decisions.
- Add tests under `tests/` for behavior changes. Exercise SQL, permissions and locking in `scripts/test-postgres.cjs`. Keep external notifications outside transactions that can retry.
- The optional [native simulator](docs/mini-program-ux.md) and [browser checks](deployment/README.md#6-local-checks-and-their-limits) exercise UI workflows with fixtures.

## Local concurrency tests

Run `npm run test:load` to replay simultaneous bookings, competing drivers, lost responses and failed writes. The default is 1,000 participants per role. In PowerShell, set `$env:LOCAL_LOAD_SIZE = '5000'` before running the command to increase the population. The tests use the actual order handler with an in-memory transaction model that checks each record version on commit. They test correctness under contention. Use staging to measure network latency, PostgreSQL lock waits and pool saturation, quotas and cost.

## PostgreSQL integration

Run **npm run test:postgres** with PostgreSQL 16 installed. Set PG_BIN to the directory containing initdb and pg_ctl if they are outside PATH or the Windows default. The test creates an isolated loopback cluster, uses the real API handlers, races drivers and receives a PostgreSQL commit event through a local WebSocket. It also checks pool saturation, races two expiry workers over 6,000 fixture calls, and restores a disposable backup using pg_dump and pg_restore. The SMS provider and ticket cache are simulated locally. CI also runs against PostGIS and Redis. See the [deployment guide](deployment/README.md) for installation, data migration and recovery.

## Architecture

| Folder | Contents |
| --- | --- |
| `backend/common/` | Code shared by the servers: `postgres/` queries by area, counters, order records and contracts. |
| `backend/cloudfunctions/orders/` | `core/` (errors, config, scores), `account/`, `booking/`, `safety/`, `community/` and `notify/`. `index.js` routes requests. `maintenance.js` runs the timer. |
| `backend/cloudfunctions/admin/` | `core/` (roles, audit, paging), `people/`, `trips/` and `platform/`. `service.js` routes reads and `mutations.js` routes writes. |
| `frontend/admin/src/` | `views/`, `components/`, `lib/` and `styles/`. |
| `frontend/miniprogram/` | `pages/`, `components/` and `services/`. |

| Boundary | Responsibility |
| --- | --- |
| [Backend contracts](backend/common/contracts.ts) | Strict TypeScript validates action shapes and defines presence and overdue pickup rules. The build synchronizes both cloud packages. |
| [Dispatch rules](shared/domain/dispatch.ts) | Valid locations, distance, driver eligibility and allowed transitions. The build copies the compiled module into the orders function. |
| [Passenger controller](frontend/miniprogram/pages/passenger/controller.ts) and [driver controller](frontend/miniprogram/pages/driver/controller.ts) | Lifecycle, dispatch updates, user actions and recovery. Separate presenters map service data to screen states. |
| [Service contracts](shared/contracts/orders.ts) | Typed requests shared by the offline adapter and WeChat transport. The upload tree excludes the local adapter, sample account data and illustrated map. |
| [Orders function](backend/cloudfunctions/orders/index.js) | The [order service](backend/cloudfunctions/orders/booking/service.js) authorizes callers and coordinates booking and transitions. The [detail reader](backend/cloudfunctions/orders/booking/detail.js) projects each party’s view and requests a locked retry when a read would advance dispatch or expire a booking. |
| [Nearby offers](backend/cloudfunctions/orders/booking/fleet.js) | Each refresh loads [area rules](backend/cloudfunctions/orders/core/config.js) in one batch for the returned calls. Existing bookings keep disabled-area overrides. Missing areas use global defaults. Booking-time fares take precedence. |
| [PostgreSQL](backend/common/postgres/index.cjs) | Relational source of truth for accounts, phone bindings, applications, bookings, presence and audit history. PostGIS narrows the dispatch search. PostgreSQL constraints and row locks protect reservations. |
| [Live gateway](backend/realtime/index.cjs) | PostgreSQL commit notifications wake authorized WeChat sockets. Redis holds expiring used-ticket IDs only. The Mini Program polls during outages. |
| [Staff API](backend/cloudfunctions/admin/index.js) | [Lists](backend/cloudfunctions/admin/lists.js) apply area scope before [pagination](backend/cloudfunctions/admin/core/pagination.js). Timestamp cursors use the record ID to break ties. [Mutations](backend/cloudfunctions/admin/mutations.js) recheck access and record the audit entry inside the transaction. |
| [Staff console](frontend/admin/src/App.vue) | Vue 3, TypeScript and TDesign Vue Next. Filters are applied server-side. Excel generation uses the same masked rows as the table. |
| [Trips and service quality](backend/cloudfunctions/orders/booking/trips.js) | [Route measurement](shared/domain/areas.ts) adds each accepted GPS leg before thinning and caps billed distance at 150 km/h. Driver completion uses drop-off time. Staff closure uses the last report or boarding time if no route exists. The saved [fare rule](shared/domain/fare.ts) prices the estimate, meter and final fare. Driver extras are capped at ¥100 per trip. Ratings, complaints and appeals feed the [service score](shared/domain/quality.ts). |
| Cancellation fault | Set by the server from the [cancellation rules](shared/domain/quality.ts): a passenger cancelling within two minutes of acceptance (before arrival) is free; 无法联系乘客 blames the passenger only after the driver arrived, waited the free waiting time and called through the app; 乘客要求取消 and 道路无法通行 blame nobody. Only driver-fault cancellations lower the service score. Staff can change the judgment. |
| [Staff roles](backend/cloudfunctions/admin/core/operations.js) | Roles are sets of console sections plus an optional area scope, stored in staffRoles. An area-limited role sees and changes only orders, drivers, tickets and alerts in its areas. Only owners grant the owner role, 账号与角色 or sensitive trip data; other account managers grant only sections and areas they hold, and the console always keeps one active owner. Signing out ends the session on the server. Sensitive actions (ban, password reset, restore, closing a trip, removals) need a second confirmation in the console and `confirmed: true` on the server. |

Use separate PostgreSQL credentials for the two functions and the live gateway. The Mini Program supplies no trusted role or user ID. Order ownership comes from WeChat's cloud context. Creation reserves the passenger. Acceptance checks the order and driver inside one transaction. Cancellation, expiry and completion at drop-off release reservations. Boarding does not: the passenger and driver stay reserved while the order is pending, accepted, arrived or riding, and a riding order cannot be cancelled. The timer closes unattended pending calls, and access checks enforce the deadline even between timer runs.

Passengers and assigned drivers receive order change signals through pickup, including arrival, cancellation and boarding. Drivers without a pickup use a nearby offer feed. Both pages recheck the server after reconnecting and poll when the gateway is unavailable. Keep the driver page visible while listening for new offers.

Driver telemetry lives in driverPresence. The foreground tracker reports ordinary movement of at least 30 metres at roughly 15-second intervals, large jumps sooner, and stationary presence about every 40 seconds. A 60-second lease excludes disconnected vehicles. The location report and server-side eligibility check both use GCJ-02 coordinates. When reporting fails, the driver page clears offers and waits for a successful report before ringing again. The status strip shows when periodic refresh is in use. Keep the Mini Program open while listening. Locked-screen delivery is unverified.

The module layout above and [deployment checklist](deployment/README.md) describe the implemented design. The original QuickStart files are preserved locally under quickstart-backup outside the app roots.

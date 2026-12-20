# 金达莱出行 (Taxi-management)

A native WeChat Mini Program for calling a taxi. One AppID serves passengers and drivers. The staff console runs separately. The service ends at boarding. There is no fare calculation, payment integration or legacy backend dependency.

## Run locally

Open this directory in WeChat Developer Tools. The checked-in configuration uses local sample data in the development environment. No cloud account, location permission or phone call is required for this walkthrough.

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
npm ci --prefix miniprogram
npm ci --prefix cloudfunctions/orders
npm ci --prefix cloudfunctions/admin
npm ci --prefix admin
npm ci --prefix realtime
npm run verify
```

Verification checks formatting and lint, packages TDesign, compiles the Mini Program and shared code, runs local tests including release isolation, checks the cloud functions and gateway, then builds the Vue console. Use WeChat Developer Tools to compile the native UI. Its Build npm command can also prepare the Mini Program dependencies. The staff application runs with `npm --prefix admin run dev` once its endpoint is configured. It deliberately has no default administrator credentials.

## Development workflow

| Command | Purpose |
| --- | --- |
| `npm run format:check` / `npm run format` | Check or apply Prettier to authored JS, TypeScript and Vue files. |
| `npm run lint` | Run ESLint on JS and TypeScript, including the Mini Program pages and components. |
| `npm run components` | Prepare the native component bundle before the first standalone test run. |
| `npm test` | Compile, synchronize the deployment copies and run the Node test suite. |
| `npm run check:server` | Check JavaScript using TypeScript and JSDoc. |
| `npm --prefix admin run build` | Type-check Vue and build the static console in `admin/dist`. |
| `npm run check:production` | Validate production configuration offline. Requires private settings. |

Use [the environment template](.env.example) as a variable inventory. Configure each process separately as described in the [deployment guide](deployment/README.md). Server processes read environment variables directly. Only public browser settings belong in `admin/.env.local`. Keep approved Mini Program release inputs in ignored `deployment.<env>.local.json` files, based on [the public template](deployment.example.json).

### Source ownership

- Edit shared rules in `shared/contracts.ts`, SQL in `shared/postgres.cjs` and dispatch rules in `miniprogram/services/dispatch.ts`. Run `npm run build` and include the synchronized copies with the change. Independent deployments need those files.
- Use two spaces, single quotes and no semicolons. Keep native event handlers thin and update presenters separately from controllers. Use stable error codes for client decisions.
- Add tests under `tests/` for behavior changes. Exercise SQL, permissions and locking in `scripts/test-postgres.cjs`. Keep external notifications outside transactions that can retry.
- The optional [native simulator](docs/mini-program-ux.md) and [browser checks](deployment/README.md#6-local-checks-and-their-limits) exercise UI workflows with fixtures.

## Local concurrency tests

Run `npm run test:load` to replay simultaneous bookings, competing drivers, lost responses and failed writes. The default is 1,000 participants per role. In PowerShell, set `$env:LOCAL_LOAD_SIZE = '5000'` before running the command to increase the population. The tests use the actual order handler with an in-memory transaction model that checks each record version on commit. They test correctness under contention. Use staging to measure network latency, PostgreSQL lock waits and pool saturation, quotas and cost.

## PostgreSQL integration

Run **npm run test:postgres** with PostgreSQL 16 installed. Set PG_BIN to the directory containing initdb and pg_ctl if they are outside PATH or the Windows default. The test creates an isolated loopback cluster, uses the real API handlers, races drivers and receives a PostgreSQL commit event through a local WebSocket. It also checks pool saturation, races two expiry workers over 6,000 fixture calls, and restores a disposable backup using pg_dump and pg_restore. The SMS provider and ticket cache are simulated locally. CI also runs against PostGIS and Redis. See the [deployment guide](deployment/README.md) for installation, data migration and recovery.

## Architecture

| Boundary | Responsibility |
| --- | --- |
| [Shared contracts](shared/contracts.ts) | Strict TypeScript validates action shapes, normalizes driver data, and defines presence and overdue pickup rules. The build synchronizes both cloud packages. |
| [Dispatch rules](miniprogram/services/dispatch.ts) | Valid locations, distance, driver eligibility and allowed transitions. The build copies the compiled module into the orders function. |
| [Passenger controller](miniprogram/pages/passenger/controller.ts) and [driver controller](miniprogram/pages/driver/controller.ts) | Lifecycle, dispatch updates, user actions and recovery. Separate presenters map service data to screen states. |
| [Service contracts](miniprogram/services/contract.ts) | Typed requests shared by the offline adapter and WeChat transport. The upload tree excludes the local adapter, sample account data and illustrated map. |
| [Orders function](cloudfunctions/orders/index.js) | Mini Program entry point. Separate modules handle identity, fleet queries, order transactions, map lookups, subscription delivery and scheduled expiry. |
| [PostgreSQL](shared/postgres.cjs) | Relational source of truth for accounts, phone bindings, applications, bookings, presence and audit history. PostGIS narrows the dispatch search. PostgreSQL constraints and row locks protect reservations. |
| [Live gateway](realtime/index.cjs) | PostgreSQL commit notifications wake authorized WeChat sockets. Redis holds expiring used-ticket IDs only. The Mini Program polls during outages. |
| [Staff API](cloudfunctions/admin/index.js) | HTTP and session handling route requests to [lists](cloudfunctions/admin/lists.js), [dashboard metrics](cloudfunctions/admin/dashboard.js) and [mutations](cloudfunctions/admin/mutations.js). Each mutation rechecks access and records its audit entry inside the transaction. |
| [Staff console](admin/src/App.vue) | Vue 3, TypeScript and TDesign Vue Next. Filters are applied server-side. Excel generation uses the same masked rows as the table. |

Use separate PostgreSQL credentials for the two functions and the live gateway. The Mini Program supplies no trusted role or user ID. Order ownership comes from WeChat's cloud context. Creation reserves the passenger. Acceptance checks the order and driver inside one transaction. Cancellation, expiry and boarding release reservations. The timer closes unattended pending calls, and access checks enforce the deadline even between timer runs.

Passengers and assigned drivers receive order change signals through pickup, including arrival, cancellation and boarding. Drivers without a pickup use a nearby offer feed. Both pages recheck the server after reconnecting and poll when the gateway is unavailable. Keep the driver page visible while listening for new offers.

Driver telemetry lives in driverPresence. The foreground tracker reports ordinary movement of at least 30 metres at roughly 15-second intervals, large jumps sooner, and stationary presence about every 40 seconds. A 60-second lease excludes disconnected vehicles. The location report and server-side eligibility check both use GCJ-02 coordinates. When reporting fails, the driver page clears offers and waits for a successful report before ringing again. The status strip shows when periodic refresh is in use. Keep the Mini Program open while listening. Locked-screen delivery is unverified.

The module layout above and [deployment checklist](deployment/README.md) describe the implemented design. The original QuickStart files are preserved locally under quickstart-backup outside the app roots.

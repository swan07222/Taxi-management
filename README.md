# 金达莱出行

A native WeChat Mini Program for calling a taxi. One AppID serves passengers and drivers. The staff console runs separately. The service ends at boarding. There is no fare calculation, payment integration or legacy backend dependency.

## Run locally

Open this directory in WeChat Developer Tools. The checked-in configuration uses local sample data in the development environment. No cloud account, location permission or phone call is required for this walkthrough.

1. Select a pickup, optionally select a destination, then tap 一键叫车.
2. Tap 演示 · 切换到司机. The test driver starts on duty after a reset. If necessary, tap 开始接单.
3. Pick a nearby call and tap 抢单. Confirm 已到达 and 乘客已上车（完成）. Inspect both roles and 我的 → 我的行程.
4. Test cancellation by either party, the driver's mandatory reason, and expiry after five minutes. Rebooking requires the passenger to tap 重新叫车. 我的 → 重置演示数据 clears this simulator's records.

Two demo roles share local storage on one simulator. Phone calls, navigation and SOS are intercepted. For independent phones or simulator identities, use a configured test environment as described in the [deployment guide](deployment/README.md). No cloud environment or public release has been changed by building this repository.

## Reproducible build

Use Node.js 22.12 or later and npm. Run from the project root.

```sh
npm ci
npm ci --prefix miniprogram
npm ci --prefix cloudfunctions/orders
npm ci --prefix cloudfunctions/admin
npm ci --prefix admin
npm run verify
```

The verification task packages the TDesign components, type-checks the Mini Program, compiles shared dispatch logic, runs local tests including release isolation, and builds the Vue console. Use WeChat Developer Tools to compile the native UI. Its Build npm command can also prepare the Mini Program dependencies. The staff application runs with `npm --prefix admin run dev` once its endpoint is configured. It deliberately has no default administrator credentials.

## Architecture

| Boundary | Responsibility |
| --- | --- |
| [Dispatch rules](miniprogram/services/dispatch.ts) | Valid locations, distance, driver eligibility and allowed transitions. The build copies the compiled module into the orders function. |
| [Ride controller](miniprogram/pages/index/controller.ts) | Visible-page lifecycle, single in-flight user action, role changes, polling, recovery and watcher disposal. The presenter maps state to labels and map markers. |
| [Service contracts](miniprogram/services/contract.ts) | Typed requests shared by the offline adapter and WeChat transport. The upload tree excludes the local adapter, sample account data and illustrated map. |
| [Orders function](cloudfunctions/orders/index.js) | Mini Program entry point. Separate modules handle identity, fleet queries, order transactions, map lookups, subscription delivery and scheduled expiry. |
| [Staff API](cloudfunctions/admin/index.js) | HTTP entry point. Access checks, signed sessions, data projections, filtered reads, roster changes, settings and append-only administrative logs. |
| [Staff console](admin/src/App.vue) | Vue 3, TypeScript and TDesign Vue Next. Filters are applied server-side. Excel generation uses the same masked rows as the table. |

The two deployable functions share no credentials. The Mini Program supplies no trusted role or user ID. Order ownership comes from WeChat's cloud context. Creation reserves the passenger. Acceptance checks the order and driver inside one transaction. Cancellation, expiry and boarding release reservations. The timer closes unattended pending calls, and access checks enforce the deadline even between timer runs.

The passenger waits on an owner-scoped listener with polling recovery. Drivers query pending orders every five seconds while available and visible. The foreground location tracker samples at 15-second intervals and skips movement below 30 metres. Stationary drivers renew their presence separately. A 60-second lease excludes disconnected vehicles. The location report and server-side eligibility check both use GCJ-02 coordinates.

The [original plan](IMPLEMENTATION_PLAN.md) records the proposed scope. The module layout above and [deployment checklist](deployment/README.md) describe the implemented design. The original QuickStart files are preserved locally under quickstart-backup outside the app roots.

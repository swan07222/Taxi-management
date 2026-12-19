# 金达莱出行 deployment and acceptance checklist

This repository contains code and configuration templates. No remote changes occur during local verification. Use an isolated test environment for the first connected checks. Do not publish the simulator project directly.

## 1. WeChat and CloudBase

- Verify the existing AppID in project.config.json. Confirm the approved service category, privacy guide for position and phone number, phone verification capability and quota, foreground location, place selection, and location update permissions.
- Choose a new CloudBase environment associated with the Mini Program. Confirm support for Node transactions, geospatial indexes, geoNear and scheduled functions. Use document-level rules and watch only when supported. If watch is unavailable, turn it off and keep all direct database access denied.
- Create the seven collections specified in [database.json](database.json). The JSON is a setup reference. Apply the indexes and permissions in the environment and verify their effective state. Unique driver phone and admin username indexes must be in place before accepting writes. Create settings/default from settingsDocument and enter the actual city. All timestamps are epoch milliseconds. The reporting day uses UTC+8.
- Set every collection to deny direct reads and writes. When watch is enabled, apply only the orders read exception in database.json. Test that a second passenger cannot query another person's order. No client may write any collection. Administrative access is via the staff function only.
- Populate admins with a username and a bcrypt passwordHash generated locally using a trusted password tool. Use a private password of at most 72 UTF-8 bytes. Never place a cleartext password in the database or client build. Use a dedicated server-only random signing key and configure gateway login throttling.

## 2. Cloud functions

Build with `npm run build` before deployment. Deploy both folders with their pinned package locks and cloud dependency installation. Use a Node runtime supporting Object.hasOwn. Configure the orders timer and OpenAPI permissions from cloudfunctions/orders/config.json. Do not expose orders as an anonymous HTTP service.

| Function | Environment variable | Purpose |
| --- | --- | --- |
| orders | TENCENT_MAP_KEY | Server-side Tencent reverse geocoding. Confirm authorization and quota first. Without it, select a named pickup manually. |
| orders | ACCEPT_TEMPLATE_ID | Same approved one-time subscription template ID as the Mini Program. |
| orders | ACCEPT_TEMPLATE_FIELDS | JSON mapping approved template field IDs to the values name, plate, pickup, status or phone. For example, use `{"thing1":"plate"}` only if that field actually represents the vehicle plate. |
| admin | ADMIN_ORIGIN | Exact HTTPS console origin including scheme and host, without a trailing slash. |
| admin | ADMIN_TOKEN_SECRET | Independent random signing secret of at least 32 bytes, provisioned only in the function. |

Use HTTPS gateway proxy integration for admin, passing the request body, Origin, Authorization and HTTP method. Permit POST and OPTIONS for the selected console origin. Restrict admin cloud invocation to the gateway. Verify preflight and successful and rejected sign-ins. A signed session expires after two hours. A notification failure does not undo an accepted pickup. Check function logs for failed sends. The timer processes up to 100 overdue calls per minute. Check backlog at expected peak volumes and adjust the batch before release if needed.

For the first test, confirm that the gateway passes the original origin and authorization headers. Confirm that a timer invocation supplies Type equal to Timer and TriggerName equal to expireOrders. Never expose the cleanup handler as a second HTTP endpoint.

## 3. Mini Program packaging

Copy deployment.example.json to deployment.local.json. Enter the approved public settings only. Use the client-approved service agreement, environment ID and template ID. The default is foreground location. Enable background declarations only if approved. The driver should still keep the Mini Program visible to receive new calls. The foreground workflow never assumes background execution.

Spoken call alerts are off by default (`"voice": false`). To turn them on, first add the free plugin 微信同声传译 (AppID wx069ba97219f66d99) in the Mini Program backend under 设置 → 第三方设置 → 插件管理, then set `"voice": true`. The release build adds the plugin to app.json. Without the plugin in the backend, the build fails to compile. Drivers always get vibration and the chime, even if speech fails. The plugin allows 100 speech requests a minute and 20,000 a day.

Run `npm run package:wechat`. It creates a new timestamped release directory, type-checks its client sources, and checks the uncompressed source footprint. Open the generated project in Developer Tools. Confirm the final compiled main package is below 2 MB. Verify the app name and icon in the WeChat account separately. The image in the header is the supplied 132 × 132 PNG. The account icon and public name are managed outside the source code.

## 4. Staff site

Set VITE_ADMIN_ENDPOINT to the deployed HTTPS admin endpoint in admin/.env.local, then run `npm --prefix admin run build`. Deploy admin/dist to the configured static site with its own approved domain. Do not put an admin password, map key or signing secret in a Vite variable. Verify that the deployed origin matches ADMIN_ORIGIN exactly. Add an initial driver using a test phone number controlled by the team. Use the phone number the driver will verify in WeChat.

## 5. Connected acceptance

- Use separate WeChat test identities. Check privacy consent, refusal, first phone authorization, subsequent login, verified driver binding and passenger-only restrictions.
- Test a manual pickup away from the device and a destination-free call. Test inside and outside 2,500 metres. Verify that offline, stale, disabled and busy drivers are excluded.
- Race two drivers for one pending order. Race two calls for one driver. Check the database reservations, cancellation at acceptance, server expiry at five minutes and recovery after a dropped connection.
- Verify watch and fallback polling, contact visibility, subscription denial and delivery, cancellation reasons, physical-device audio and vibration, navigation handoff and boarding. Never place a test emergency call.
- Check the admin dashboard, list masking, filtered workbook, order detail timestamps, settings, logs and rejected unauthenticated requests on the actual HTTP gateway.
- Have the client review the trial build before replacing the existing release. Retain the previous version until the new service is verified.

## 6. Local checks and their limits

Run `npm run verify` to build and run the offline suite. The identity integration test sends two distinct identities through the actual request handlers with an in-memory repository and simulated WeChat APIs. The transaction tests simulate write conflicts. These checks cannot establish the behavior of a deployed database, physical GPS or WeChat account approvals.

The optional browser test uses a test-only build with network interception. Make Playwright available to Node and set CHROME_PATH to a local Chrome executable if the bundled browser is unavailable. Run the following in a fresh PowerShell session at the project root. Keep the fixture build separate from admin/dist.

```powershell
$env:VITE_ADMIN_ENDPOINT = 'https://fixture.test/api'
npm.cmd --prefix admin run build -- --outDir ../.test-build/admin
node scripts/admin-smoke.cjs
Remove-Item Env:VITE_ADMIN_ENDPOINT
```

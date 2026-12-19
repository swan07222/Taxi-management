# 金达莱出行 deployment and acceptance checklist

This repository contains code and configuration templates. No remote changes occur during local verification. Use an isolated test environment for the first connected checks. Do not publish the simulator project directly.

## 1. WeChat and CloudBase

- Verify the existing AppID in project.config.json. Confirm the approved service category, the privacy guide for location and phone number, foreground location, place selection, and location update permissions. Users sign in with WeChat only and bind a phone by SMS through the client's provider. WeChat's paid getPhoneNumber is not used.
- Use two CloudBase environments: **dev** for testing and **prod** for release. Copy deployment.example.json to deployment.dev.local.json and deployment.prod.local.json. Build with `npm run package:wechat -- dev` or `npm run package:wechat -- prod`. Never point a test build at prod.
- Choose a new CloudBase environment associated with the Mini Program. Confirm support for Node transactions, geospatial indexes, geoNear and scheduled functions. Use document-level rules and watch only when supported. If watch is unavailable, turn it off and keep all direct database access denied.
- Create the collections specified (including offers, smsCodes and smsPhones) in [database.json](database.json). The JSON is a setup reference. Apply the indexes and permissions in the environment and verify their effective state. Unique user phone, driver phone and admin username indexes must be in place before accepting writes. Create settings/default from settingsDocument and enter the actual city. All timestamps are epoch milliseconds. The reporting day uses UTC+8.
- Set every collection to deny direct reads and writes. When watch is enabled, apply only the orders and offers read exceptions in database.json. The offers collection holds only a map cell and timestamps. Pickup addresses and phone numbers never appear in it, so signed-in drivers can watch it safely. Test that a second passenger cannot query another person's order. No client may write any collection. Administrative access is via the staff function only.
- Populate admins with a username and a bcrypt passwordHash generated locally using a trusted password tool. Use a private password of at most 72 UTF-8 bytes. Never place a cleartext password in the database or client build. Use a dedicated server-only random signing key and configure gateway login throttling.

## 2. Cloud functions

Build with `npm run build` before deployment. Deploy both folders with their pinned package locks and cloud dependency installation. Use a Node runtime supporting Object.hasOwn. Configure the orders timer and OpenAPI permissions from cloudfunctions/orders/config.json. Do not expose orders as an anonymous HTTP service.

| Function | Environment variable | Purpose |
| --- | --- | --- |
| orders | APP_ENV | `dev` or `prod`. In prod the development SMS provider is refused. |
| orders | SMS_PROVIDER | Name of the SMS adapter in cloudfunctions/orders/sms.js. `dev` only logs the code. Add the client's provider as a new entry and keep its keys in environment variables. |
| orders | SMS_CODE_SECRET | Random secret of at least 16 bytes. Codes are stored only as HMAC hashes. |
| orders | TEST_PHONE, TEST_CODE | Shared test account that gets no SMS and may be bound by several WeChat accounts. Outside prod it defaults to `1234567890` / `123456`. In prod it is on only when both are set (for example during WeChat review); remove them afterwards. `TEST_PHONE=off` turns it off anywhere. |
| orders | TENCENT_MAP_KEY | Server-side Tencent reverse geocoding. Confirm authorization and quota first. Without it, select a named pickup manually. |
| orders | ACCEPT_TEMPLATE_ID | Same approved one-time subscription template ID as the Mini Program. |
| orders | ACCEPT_TEMPLATE_FIELDS | JSON mapping approved template field IDs to the values name, plate, pickup, status or phone. For example, use `{"thing1":"plate"}` only if that field actually represents the vehicle plate. |
| admin | ADMIN_ORIGIN | Exact HTTPS console origin including scheme and host, without a trailing slash. |
| admin | ADMIN_TOKEN_SECRET | Independent random signing secret of at least 32 bytes, provisioned only in the function. |

Use HTTPS gateway proxy integration for admin, passing the request body, Origin, Authorization and HTTP method. Permit POST and OPTIONS for the selected console origin. Restrict admin cloud invocation to the gateway. Verify preflight and successful and rejected sign-ins. A signed session expires after two hours. A notification failure does not undo an accepted pickup. Check function logs for failed sends. The timer processes up to 100 overdue calls per minute. Check backlog at expected peak volumes and adjust the batch before release if needed.

For the first test, confirm that the gateway passes the original origin and authorization headers. Confirm that a timer invocation supplies Type equal to Timer and TriggerName equal to expireOrders. Never expose the cleanup handler as a second HTTP endpoint.

Every request writes one JSON log line with `requestId`, `action`, a hashed actor, `ms`, `ok` and an error `code`. Errors shown in the app include the same request ID, so a user's screenshot leads straight to the log line. In the CloudBase console, add an alarm on the orders function's error rate and on any `"code":"INTERNAL"` log lines.

Built-in limits: 6 calls an hour per passenger, 3 passenger cancellations in 30 minutes, and per SMS code 60 s between resends, 5 minutes to expire and 5 wrong tries. Each user and each phone can receive at most 10 SMS codes a day.

## 3. Mini Program packaging

Copy deployment.example.json to deployment.local.json. Enter the approved public settings only. Use the client-approved service agreement, environment ID and template ID. The default is foreground location. Enable background declarations only if approved. The driver should still keep the Mini Program visible to receive new calls. The foreground workflow never assumes background execution.

Spoken call alerts are off by default (`"voice": false`). To turn them on, first add the free plugin 微信同声传译 (AppID wx069ba97219f66d99) in the Mini Program backend under 设置 → 第三方设置 → 插件管理, then set `"voice": true`. The release build adds the plugin to app.json. Without the plugin in the backend, the build fails to compile. Drivers always get vibration and the chime, even if speech fails. The plugin allows 100 speech requests a minute and 20,000 a day.

Run `npm run package:wechat`. It creates a new timestamped release directory, type-checks its client sources, and checks the uncompressed source footprint. Open the generated project in Developer Tools. Confirm the final compiled main package is below 2 MB. Verify the app name and icon in the WeChat account separately. The image in the header is the supplied 132 × 132 PNG. The account icon and public name are managed outside the source code.

## 4. Staff site

Set VITE_ADMIN_ENDPOINT to the deployed HTTPS admin endpoint in admin/.env.local, then run `npm --prefix admin run build`. Deploy admin/dist to the configured static site with its own approved domain. Do not put an admin password, map key or signing secret in a Vite variable. Verify that the deployed origin matches ADMIN_ORIGIN exactly. Staff cannot create users or drivers. A driver signs in to the mini program, binds a phone by SMS, then submits 我的 → 申请成为司机. Staff approve or reject (with a reason) under 司机审核. Staff can edit the name, plate and vehicle model, but the phone always comes from the SMS binding.

## 5. Connected acceptance

- Use separate WeChat test identities. Check privacy consent, refusal, SMS binding (resend wait, wrong code, expiry, one phone per WeChat account), subsequent login, the driver application with approval and rejection, and passenger-only restrictions.
- Account deletion (我的 → 注销账号): refused during an active trip; afterwards the phone is free to bind again, the order rows keep no phone, and a banned account stays banned. Turn location permission off and check the 打开定位设置 screens on both sides; turn the network off and on and check that the app recovers by itself.
- Test a manual pickup away from the device and a destination-free call. Test inside and outside 2,500 metres. Verify that offline, stale, disabled and busy drivers are excluded.
- Race two drivers for one pending order. Race two calls for one driver. Check the database reservations, cancellation at acceptance, server expiry at five minutes and recovery after a dropped connection.
- Verify watch and fallback polling, contact visibility, subscription denial and delivery, cancellation reasons, physical-device audio and vibration, navigation handoff and boarding. Never place a test emergency call.
- Check the admin dashboard, list masking, filtered workbook, order detail timestamps, settings, logs and rejected unauthenticated requests on the actual HTTP gateway.
- Have the client review the trial build before replacing the existing release. Retain the previous version until the new service is verified.

## 6. Local checks and their limits

The project is kept in local git with no hosted remote. After cloning or copying the folder, run `git config core.hooksPath .githooks` once. From then on every commit runs `npm run verify` first and is stopped if it fails. Back up the project folder, including the hidden .git folder, to keep the history.

Run `npm run verify` to build, run the offline suite, type-check the cloud functions (JSDoc `checkJs`, not a full TypeScript conversion), and build the staff site. The identity integration test sends two distinct identities through the actual request handlers with an in-memory repository and simulated WeChat APIs. The transaction tests simulate write conflicts. These checks cannot establish the behavior of a deployed database, physical GPS or WeChat account approvals.

The optional browser test uses a test-only build with network interception. Make Playwright available to Node and set CHROME_PATH to a local Chrome executable if the bundled browser is unavailable. Run the following in a fresh PowerShell session at the project root. Keep the fixture build separate from admin/dist.

```powershell
$env:VITE_ADMIN_ENDPOINT = 'https://fixture.test/api'
npm.cmd --prefix admin run build -- --outDir ../.test-build/admin
node scripts/admin-smoke.cjs
Remove-Item Env:VITE_ADMIN_ENDPOINT
```

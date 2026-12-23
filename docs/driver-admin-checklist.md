# Driver and admin implementation checklist

The checks below cover the driver Mini Program, staff console and related services. All test records were synthetic. Implementation and local verification are separate from production rollout.

## P0

- [x] D01 · In `frontend/miniprogram/pages/driver/rules.ts` and `view.ts`, use the earlier of the order and assignment deadlines. A 20-second assignment on a five-minute order shows 0:05 and 25% after 15 seconds, then disappears at expiry. The controller rechecks the offer after waiting for GPS.
- [x] D02 · Keep SOS reachable from an incoming call, the decline and cancellation sheets, and the final fare form. Hide native maps behind the emergency dialog. Cancelling SOS preserves the underlying interaction. See `pages/driver/index.wxml` and `components/action-sheet` under `frontend/miniprogram`.
- [x] A01 · In `backend/cloudfunctions/orders/safety/sos.js` record who requested help. The staff console identifies pre-booking calls without an order and marks the platform-wide queue. Area restrictions still apply. In `backend/cloudfunctions/admin/trips/sos.js` require both alerts and sensitive access for callback and location, reject resolved calls, and audit access without storing the phone number in the audit entry.
- [x] A02 · Notify the live gateway after committed SOS changes through `backend/database/014_alert_response.sql`. Browser connections use scoped single-use tickets. In `frontend/admin/src/lib/session.ts` and `App.vue` poll every five seconds as a fallback, identify new calls even if the total is unchanged and keep the tab alert active until acknowledgment. The unresolved count remains visible until resolution.

## P1

- [x] D03 · Hide destination navigation and route planning when the passenger omitted a destination. Keep the instruction to ask the passenger.
- [x] D04 · Display the server's final fare, line items, distance and duration in a dismissible receipt. Link to order detail for verification or retry. Continue listening for offers without treating completion as a payment.
- [x] D05 · Close stale decline dialogs when an assignment leaves the feed and validate again at submission.
- [x] D06 · Require confirmation before metering. Block duplicate submissions and discard confirmation for a replaced trip.
- [x] D07 · Make the pickup map scrollable with the address on short screens, leaving the countdown and response controls outside that scroll region. See `frontend/miniprogram/components/call-takeover`.
- [x] A03 · In `frontend/admin/src/views/AlertsView.vue` and `backend/cloudfunctions/admin/trips/risk.js` support claim, investigation, escalation, takeover and resolution. Enforce ownership on the server, record the operator and retain action history in admin logs.
- [x] A04 · In `OrdersView.vue` open an exact order number through the existing scoped detail request.
- [x] A05 · In `DriversView.vue` and `OrdersView.vue` surface area-load failures with retry. Prevent saving dispatch settings while the selection is unavailable. Limit choices to permitted areas.
- [x] A06 · Keep order number and status accessible on mobile. Collapse advanced filters and status chips. Check the first detail button at 375 × 812 with an active SOS banner.
- [x] A07 · Separate account restrictions from routine driver actions and retain the existing confirmation checks.
- [x] A08 · In `App.vue` provide a searchable grouped menu, preserve role restrictions and keep the menu trigger visible as links scroll.

## Other workflow improvements

- [x] Show daily fares and distance alongside completed trips, last successful position report, elapsed break, muted notification state, and the effect of declining. Show unavailable totals when final fare data is incomplete. The last receipt is available for the lifetime of the driver page.
- [x] Add permission-aware search by order number, driver keyword, passenger phone or ticket number. Keep the search term out of URLs. Link driver records to their chronological order list.
- [x] Allow a common order filter and the last five successful export summaries per login. Omit phones and address strings from saved filters. Show export progress and failures.
- [x] Add scoped previous-day comparisons and dispatch links to overdue pickups, lost positions, long stops and SOS. Missing comparative figures display a dash.

## Evidence and release checks

- [x] Run `npm.cmd run verify` for formatting, static checks, builds and regressions. Run `node scripts/test-simulator.cjs` for booking, driver and emergency dialog interactions.
- [x] Run `node scripts/test-postgres.cjs` with CI disabled on a disposable PostgreSQL 16 cluster. Check the migration, SOS push, callback, claim and resolution and reconcile daily totals with the completed order.
- [x] Run `scripts/admin-smoke.cjs` and `scripts/admin-ux.cjs` against a fixture build with intercepted network requests. Check desktop and mobile layouts, operator actions, failed area requests, retry, lookup and exports. Driver previews at 320 × 568 and 390 × 844 used compiled templates and styles in Chromium with native surfaces simulated.
- [ ] Follow the [deployment notes](../deployment/README.md) in the target environment. Verify the public WebSocket proxy and on-duty role coverage with synthetic incidents.
- [ ] Check native WeChat map layering, keyboard, phone handoff and screen-reader behavior on physical devices. No real emergency number was dialed.

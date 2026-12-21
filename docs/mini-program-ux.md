# 金达莱出行 · Mini Program design review

## Audit

The five registered pages are entry, passenger, driver, application and account. The old combined index page is absent. The app already owns SMS login, server eligibility, the driver feed, audio alerts and a local simulator. The console and cloud contracts stay outside this change.

| Journey | Observed problem | Decision |
| --- | --- | --- |
| Sign in | Reading the agreement reopens login. Failures disappear with the toast. | Preserve inputs and agreement state, associate errors with the next action. |
| Call | The marker at 38% height disagrees with the map centre. Controls sit at fixed viewport offsets. The sheet obscures the view. | Give the native map its own flex region. Anchor the centre of the target to the selected coordinate. Keep pickup above the map and the optional destination beside the call action. |
| Wait | An availability snapshot is presented as message delivery. A speed assumption produces an ETA. | Show confirmed status and a clock based on the server deadline. Label straight-line distance. |
| Identify car | A phone icon competes with a timeline and arrival estimate. | Lead with the plate and a labelled call action. Keep the pickup visible. |
| Drive | The first-run overlay duplicates a modal. New calls use a large ring and repeated full-width cards. | Put help within reach. Keep the audible new-call view, then a compact nearest-first list. Place acceptance next to the address and separate stop from accept. |
| Cancel | Choosing a reason immediately cancels. | Keep selection reversible until an explicit final action. |
| Apply | Failures leave an empty screen and approval immediately navigates away. | Keep a single keyboard-aware form with inline recovery and distinct review outcomes. The existing application API accepts no document fields. |
| Account | Nested views have no native back stack. Errors resemble empty results. | Use native routes, explicit retries and detail views. Separate routine and destructive actions. |

## Design 2 · Modern expressive

[Approved passenger screen](ui-review/styles/02-expressive.png) · [Concept comparison](ui-review/styles/passenger-comparison.png)

The shared rules live in `frontend/miniprogram/app.wxss`. Native Chinese system fonts stay readable offline. Respect WeChat text preferences up to 125%, allow the pickup to wrap, and make room for the address before the illustration.

| Element | Specification |
| --- | --- |
| Navigation | Taxi yellow #FFCE1F, ink #16160F and the supplied flower on white. Keep the WeChat capsule clear. Night mode uses a #15212C header and light type. |
| Pickup | 28px bold street or landmark, 14px label and 16px change action. A pair of 6px checker rows divides the address from the map. Anchor the red #D53019 target at map centre. The blue device dot is independent. |
| Text | 14px caption, 16px body, 18px prominent row, 22px section heading, 28px primary address. Use 400–500 for text, 700–800 for headings and primary actions. |
| Spacing | 4px rhythm, 40rpx page edges, 10px controls, 16px sheet corners. Keep touch areas at least 44px. Reserve the bottom safe area. |
| Actions | Large actions are at least 60px tall with 24px type. Use #EAB709 for pressed, #DDE4E6 with #54636B for disabled. Hide the forward arrow while submitting. Keep the active booking action available when the nearby count is zero. |
| Icons and states | Local 24-unit line icons. Circle for pickup and blue square for destination. Use #087343 for success and #B62E31 for errors and SOS. Show status in text too. Reduce animation on request. |
| Maps | The preview illustrates a single pickup. Only the WeChat map supplies street data in the app. Preserve the real coordinates, native gestures and attribution. |

Design references include [Apple button guidance](https://developer.apple.com/design/human-interface-guidelines/buttons), [Android touch targets](https://developer.android.com/develop/ui/compose/accessibility/api-defaults), [TDesign buttons](https://github.com/Tencent/tdesign-miniprogram/blob/develop/packages/components/button/README.md), [Uber pickup identification](https://help.uber.com/en/riders/article/improving-the-pickup-experience?nodeId=15d36995-8f59-4446-b087-c0cc790234d2), [Lyft pickup contact](https://help.lyft.com/hc/en-us/all/articles/115013080908), and [local reporting on accessible pickup flows](https://peking.bjd.com.cn/content/s68c25a5de4b0221b9becb690.html).

## Verification

Open the [Design 2 gallery](ui-review/design-2/index.html) to review 12 screens, including enlarged text on a 320px device and driver night mode. The [three-screen overview](ui-review/design-2/overview.png) shows pickup, a driver request without a destination, and the assigned taxi.

WeChat Developer Tools' standalone WCC and WCSC compilers processed the templates and styles. A local Chromium harness rendered the resulting screen trees, including the TDesign button template, with simulated system controls, insets, sample data and map artwork. The control bounds checks covered 40 cases at 320 × 568, 360 × 540, 375 × 667, 390 × 844, 430 × 932 and 768 × 1024. The 320px and 430px cases used enlarged type. At 390 × 844 the map starts at 220px and the call action starts at 742px. Both stay in position during address lookup and submission.

The component simulator exercised pickup edits, map centre updates, destination selection and clearing, pickup-only booking, driver acceptance, arrival, boarding, history, cancellation, retry, expiry, night mode and simulated application review. Native map rendering and touch behaviour still need a connected WeChat session. The local previews use illustrative map data only.

### Earlier comparisons

The [previous comparison gallery](ui-review/redesign/index.html) contains 15 pairs including enlarged type and long addresses. Its [three-screen overview](ui-review/redesign/overview.png) shows sign-in, pickup and an incoming request before Design 2.

The [initial comparison gallery](ui-review/index.html) contains six earlier pairs and the state captures. The original and revised WXML were compiled with the WCC binary supplied with WeChat Developer Tools. The stylesheet compiler was also run on both versions. For layout review, a Chromium harness expanded the compiled component trees and applied the project styles with a neutral map substitute and simulated system insets. It approximated the TDesign button with the shared CTA style. These captures do not establish native map behaviour.

The review covered 22 screen states at 320 × 568, 360 × 720, 375 × 760 and 430 × 900. The narrow run included larger type and long Chinese addresses. The form, sign-in and feedback screens also ran at a reduced 390 × 440 viewport. The second pass anchored acceptance to the start of long requests, contained the scrolling call text and shortened the driver title. Automated horizontal bounds checks on the sampled controls passed after those changes.

Run the following from the project root after installing the existing dependencies.

```sh
npm run verify
npm install --prefix .test-build/simulator --no-save --ignore-scripts --no-audit --no-fund miniprogram-simulate@1.7.0 jsdom@26.1.0
node scripts/test-simulator.cjs
```

The optional [WeChat component simulator](https://github.com/wechat-miniprogram/miniprogram-simulate) loads the compiled pages as components with a local wx adapter. The tests dispatch taps on the actual Mini Program controls, including TDesign and nested custom components. The local user already has driver eligibility, so application review responses use test fixtures. All generated working copies stay under .test-build.

The [previous offline samples](ui-review/current/index.html) include the new driver pickup map area, revised passenger panel and staff views with sample data. The desktop gallery below predates these changes. That earlier layout preview used a blank surface for maps.

The [desktop simulator gallery](ui-review/wechat/index.html) shows the WeChat run with demo data. The first run exposed misaligned text buttons. A longer capture showed clipped map markers and a stale taxi after cancellation. The shared button style now centers its text. The passenger view frames both markers with a margin during pickup and restores a single pickup view when the order ends.

WeChat displayed the native map attribution and markers, but street tiles did not appear during testing. Verify the live map, drag accuracy, system keyboard, voice, vibration and device fonts on a phone. SMS delivery, cloud dispatch and connected driver review still need configured services. Nothing was published.

### Desktop simulator

The desktop runner uses WeChat Developer Tools and its local Service Port. Run the component setup above first. With the port enabled in the IDE, use PowerShell from the repository root.

```powershell
npm.cmd install --prefix .test-build/ide-tests --no-save --ignore-scripts --no-audit --no-fund miniprogram-automator@0.13.0
$project = node scripts/test-wechat-ide.cjs --prepare
if ($LASTEXITCODE -ne 0) { throw "Demo setup failed" }
$cli = 'C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat'
& $cli auto --project $project --auto-port 19427
```

After the isolated project opens on the demo phone form, run the following in the same shell.

```powershell
node scripts/test-wechat-ide.cjs $project 19427
```

Each run needs a fresh copy. The preparation step checks for a blank cloud environment, labels the entry page with a unique run ID and isolates storage keys in the copy. The runner checks the ID before its first input and disconnects at the end. It writes screenshots to `.test-build/ide-tests/screens-project-*`. The CLI can exit successfully even when the IDE reports a disabled Service Port. Only the runner's final PASS confirms that the journey completed.

Both runners follow the demo login, booking, driver acceptance, arrival, boarding, history and trip detail through the page controls. The desktop run checks a pickup-only booking, opens help, feedback and settings, then switches to night mode for a second request. It checks that the driver confirms cancellation and that the rider sees a reason and can retry. The component suite also covers destination selection, passenger cancellation, expiry and application review.

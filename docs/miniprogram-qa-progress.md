# Mini Program QA progress

Status: exploration in progress. This is a checkpoint, not the final QA report.

## Environment

- WeChat Developer Tools 2.02.2612010 Stable, project JinDalLai, iPhone 12/13 simulator.
- Settings displayed “当前版本 本地演示”. The emergency dialog stated that demo mode does not notify the platform or make calls. The checked-in configuration has an empty cloud environment and the preview runtime uses local demo data.
- A synthetic passenger trip was created, accepted by the demo driver, marked arrived and boarded, and completed. The driver was returned to offline and the passenger was returned to the home screen. The completed synthetic trip remains in local demo history. Existing demo data was not reset.
- No physical device, live SMS, production backend, real payment, real telephone call, or real emergency alert was tested.
- Screenshots were captured in the computer-control session for the screens described below. They have not yet been exported as separate evidence files.

## Feature map

- Entry and account binding, passenger booking and trip states, driver availability and dispatch, driver application, account and trip history, driver profile and documents, help, service center, and sharing are registered in `frontend/miniprogram/app.json`.
- Passenger home includes pickup, destination, map, emergency help, optional driver note, booking, account, and trip receipt.
- Driver home includes online/offline, offer acceptance, pickup and arrival, boarding confirmation, active trip, fare completion, receipt, and emergency help.
- The account hub links to role switching, history or driver documents, help, support, feedback, and settings.

## Checklist

- [x] Locate WeChat Developer Tools and identify the running project.
- [x] Establish visible local demo mode and inspect runtime configuration.
- [x] Explore passenger home, account, populated trip history, help, destination list, optional driver note, waiting state and completed trip screen.
- [x] Explore driver home, account, profile, settings, emergency confirmation, online/offline, incoming offer, pickup, arrival, boarding, active trip, fare breakdown and receipt.
- [x] Enter and clear a synthetic note containing Chinese, English, punctuation and an emoji.
- [x] Run one synthetic booking through driver completion and check both role receipts.
- [ ] Finish exploring all accessible pages, including entry/binding, application, feedback, service, sharing and additional history details.
- [ ] Create prioritized test cases with expected results.
- [ ] Execute validation, interruptions, duplicate clicks, state restoration, negative paths and boundary inputs.
- [ ] Repeat potential defects and record reproduction frequency.
- [ ] Capture and save separate screenshot evidence with each confirmed defect.
- [ ] Test alternate simulator sizes and inspect each accessible screen.
- [ ] Identify and perform physical-device tests when available.
- [ ] Produce the requested complete QA report and release assessment.

## Observations requiring investigation

- Passenger help says SOS appears on the map after requesting a ride until drop-off. SOS was already visible on the passenger home screen before booking. Reopen both screens and verify the wording and intended behavior before filing a defect.
- On the driver's accepted-trip view, the passenger contact row initially appeared partially covered by the fixed bottom actions. A swipe on the content revealed the full row and contact button. Reproduce at several screen sizes and determine whether the initial presentation needs an affordance or layout change.
- The demo driver's account hub and profile displayed different masked phone numbers. Determine whether these are intentional independent demo fixtures and whether production uses consistent identity data before classifying.
- The simulator destination action sheet displayed an English “Cancel” label in the Chinese interface. Check the Developer Tools locale and a physical Chinese-locale device before attributing this to the application.

## Handoff

The user requested GPT-6.3 Astra with high reasoning for test planning after exploration. No automatic switch of the active assistant model was available. Continue the remaining exploration as needed, create the test plan, then use computer control for functional and visual testing. Do not alter application source or reset existing data. Use only the local demo and synthetic data. Save screenshot files and distinguish untested, suspected and confirmed outcomes in the final report.

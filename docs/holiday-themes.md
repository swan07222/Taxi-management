# Holiday artwork for 金达莱出行

The [shared calendar](../shared/domain/holidays.ts) chooses one illustration using Beijing time. Both clients check it when shown and schedule a single refresh at the next Beijing midnight. Vite serves the [original images](../shared/assets/holidays) on the staff site. WeChat bundles [smaller offline copies](../frontend/miniprogram/assets/holidays). Neither client needs a calendar service.

## Updating the artwork

Keep the same filenames in both directories. When changing an original, run the following from the repository root to regenerate the Mini Program JPEGs. Sharp is optional for ordinary builds. The encoder uses a maximum width of 288 pixels and JPEG quality 60.

```sh
npm install --no-save --package-lock=false sharp@0.35.6
node scripts/optimize-holidays.cjs
npm run verify
```

Include the updated mobile copies in the same commit as the originals. If retiring a festival, remove its JPEG from both directories. The package tests check the filenames and the combined [image and audio budget](performance-baseline.md#mini-program-release-package).

## Gallery

| Festival | Illustration | Festival | Illustration |
| --- | --- | --- | --- |
| 元旦 | ![City fireworks](../shared/assets/holidays/new-year.jpg) | 腊八节 | ![Laba porridge](../shared/assets/holidays/laba.jpg) |
| 除夕 | ![Family hotpot](../shared/assets/holidays/eve.jpg) | 春节 | ![Lanterns and plum blossoms](../shared/assets/holidays/spring.jpg) |
| 元宵节 | ![Carp lantern](../shared/assets/holidays/lantern.jpg) | 妇女节 | ![Magnolias](../shared/assets/holidays/women.jpg) |
| 清明节 | ![Rain over a willow-lined bridge](../shared/assets/holidays/qingming.jpg) | 劳动节 | ![Taxi at sunrise](../shared/assets/holidays/labour.jpg) |
| 儿童节 | ![Swallow kite](../shared/assets/holidays/children.jpg) | 端午节 | ![Dragon boat race](../shared/assets/holidays/dragon.jpg) |
| 七夕节 | ![Two magpies over a bridge](../shared/assets/holidays/qixi.jpg) | 教师节 | ![School books and sunflowers](../shared/assets/holidays/teachers.jpg) |
| 中秋节 | ![Moon rabbit](../shared/assets/holidays/moon.jpg) | 国庆节 | ![Great Wall](../shared/assets/holidays/national.jpg) |
| 重阳节 | ![Chrysanthemums and mountain ridges](../shared/assets/holidays/ninth.jpg) | 冬至 | ![Dumplings on a snowy day](../shared/assets/holidays/winter.jpg) |

## Display rules

- In WeChat on phones and desktop, the passenger header uses spare room beside the name. A service announcement, connection issue, blocked account, location issue or booking takes priority. The driver sees art in the existing skyline area only when offline in daylight mode without a warning. Small screens can hide that area to keep the controls accessible.
- The account header can show a greeting between trips. Use **我的 → 设置 → 节日装饰** to disable decoration on that device for both roles.
- The staff website uses the branding area at sign-in and space beside the dashboard heading. At narrow widths the greeting or art hides to protect the controls. The dispatch map and other work screens stay unchanged.
- Spring Festival and National Day each use seven days of artwork. The other scenes last one calendar day. A coincident lunar festival takes priority. These are design choices independent of official days off.
- The lunar dates and solar terms cover 2025–2036. Extend the table before 2037 using the [Hong Kong Observatory conversion tables](https://www.hko.gov.hk/en/gts/time/conversion.htm). Check the preceding December for Laba and skip leap-month repeats. Fixed Gregorian events continue outside the table.
- The device clock supplies the current time. Missing art falls back to the ordinary layout. No live location or account data determines which holiday is selected.

## Preview checks

Run `npm run verify` to check dates and release contents. The optional `node scripts/test-simulator.cjs` and `node scripts/admin-smoke.cjs` fixtures exercise Spring Festival without altering the system clock. See [Mini Program checks](mini-program-ux.md) for test setup.

<details>
<summary>Original artwork prompt for the built-in image generator</summary>

Use case: illustration-story. Create ONE production sprite sheet image asset, very WIDE landscape canvas ratio 2.4:1. Perfect regular GRID OF EXACTLY 4 COLUMNS AND 4 ROWS of 16 ultra-wide panoramic Chinese travel illustration scenes. Each tile is an equal full-bleed rectangular miniature poster with 2.4:1 landscape aspect. The canvas must be filled edge to edge, NO gutters, ZERO margins or dividing lines, no rounded corners, no labels, no typography, absolutely NO text anywhere. Boundaries are precisely at x=25%,50%,75% and y=25%,50%,75%. No overlap across tiles.

Art direction: bespoke contemporary Chinese festival travel campaign, sophisticated elegant hand-printed gouache and layered colorful cut paper, crisp bold silhouettes, softly grainy matte ink textures, strong graphic reduction with sweeping curves and atmospheric layers. Each image a complete scenic postcard, each has its own distinct color palette and one very clear LARGE central motif readable at tiny sizes. No icons, no stickers, no gradients on white, no 3d. Center the main subject of every panel so it survives slight horizontal and vertical trimming.

ROW 1 left to right: 1. New Year's Day, dazzling giant gold and peach fireworks over a snowy deep blue city skyline and river. 2. Chinese New Year's Eve, steaming round red hotpot set for a reunion dinner in front of a glowing Chinese lattice window. 3. Spring Festival, big vivid red and gold hanging round lanterns, scarlet plum blossom branches, golden orange sky and festive curved eaves. 4. Lantern festival, a glowing illuminated hand-crafted orange carp-shaped lantern swimming over a town with little floating sky lanterns at night, dark teal.

ROW 2 left to right: 1. Women's Day, broad sweeping bouquet of large coral red and pink magnolia blossoms and green leaves, pale peach sky. 2. Qingming, calm and respectful pale misty blue-green ink-wash Jiangnan mountains, drooping willows, old arch stone bridge, rain. 3. Labor Day, prominent golden yellow taxi side view on the road silhouetted against orange sunrise and urban construction cranes. 4. Children's Day, bright yellow and red swallow kite with ribbons flying high over a green meadow and white clouds in a cyan sky.

ROW 3 left to right: 1. Dragon Boat Festival, dynamic ornate dragon headed racing boat charging through turquoise river waves. 2. Qixi Festival, two black and white magpies flying toward each other above an arched bridge in a luminous violet pink milky way. 3. Teachers' Day, open cream book on stack of books with pencil and sunflowers against forest green chalkboard. 4. Mid-Autumn Festival, charming white jade rabbit seated in front of a huge luminous gold full moon, deep indigo rolling clouds and osmanthus.

ROW 4 left to right: 1. National Day, majestic Great Wall with central watchtower winding through layered mountains under a vermilion red and gold sky. 2. Double Ninth, yellow chrysanthemums in foreground, distant mountain temple, bright red maple leaves on autumn mountain ridges. 3. Winter solstice, big blue porcelain bowl of white dumplings with steam, snowy village through window. 4. Laba festival, red bowl of red bean, jujube and lotus seed porridge, snowy branches of red berries and warm ochre background.

Count the FOUR rows and FOUR columns carefully, keep a perfectly aligned grid. No letters, no numbers.

</details>

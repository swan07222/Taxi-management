# Performance baseline

Measured 2026-12-21 on the development workstation (Windows 11, Node 24.15, PostgreSQL 16.3 local cluster). These are offline numbers: they show correctness under contention and package weight, not deployed latency, battery use or cloud cost. Rerun with the same commands before and after a change to a hot path.

## Mini Program release package

Staged with `stage()` from `scripts/release.cjs` using a test configuration (production layout, no simulator). The media totals below count the files in both the development tree and the staged release, excluding `node_modules`.

| Media | Before compression, bytes | After compression, bytes |
| --- | ---: | ---: |
| 16 holiday JPEGs | 471,642 | 109,791 |
| Driver chime | 184,966 | 21,516 |
| PNG and SVG artwork | 52,067 | 52,067 |
| **Total** | **708,675** | **183,374** |

The staged Mini Program contains 635,952 source bytes with voice and background delivery enabled. `tests/package.test.cjs` checks both trees against a 200,000-byte media budget. The release script also checks the 2,000,000-byte total source budget.

The [holiday artwork guide](holiday-themes.md#updating-the-artwork) explains how to regenerate the offline JPEGs. The original chime stays outside the release in `shared/media/call.wav`. To regenerate the MP3 after changing the source, run the following and confirm playback on a driver device.

```sh
ffmpeg -i shared/media/call.wav -map_metadata -1 -c:a libmp3lame -b:a 40k frontend/miniprogram/assets/call.mp3
```

### Historical measurements before holiday artwork

| Part | Bytes | Share |
| --- | ---: | ---: |
| **Total** | **682,288** | 100% |
| `miniprogram_npm/tdesign-miniprogram` | 192,642 | 28% |
| `assets/call.wav` (16-bit PCM, mono, 22.05 kHz) | 184,966 | 27% |
| `pages/driver` | 49,091 | 7% |
| `pages/passenger` | 44,527 | 7% |
| `shared/domain` | 26,926 | 4% |
| `assets/logo.png` | 23,673 | 3% |
| `pages/account` | 21,546 | 3% |

## Staff console bundle

From `npm --prefix frontend/admin run build` (Vite, minified).

| Chunk | kB | gzip kB |
| --- | ---: | ---: |
| `index` (Vue, router, TDesign shell) | 255.0 | 87.0 |
| `export` (spreadsheet writer, loaded on export only) | 134.5 | 41.4 |
| Largest route: `AreasView` | 11.7 | 4.3 |
| Largest route: `OrdersView` | 11.5 | 4.7 |
| Shared CSS `index` | 83.4 | 10.6 |

Routes and the export library are already split. `index` grew from 243.9 kB to 255.0 kB with the Vue 3.5.18 → 3.5.48 security update.

## Contention (in-memory, `node --test tests/load.test.cjs`, 1,000 per role)

Three runs, warm.

| Scenario | Run 1 ms | Run 2 ms | Run 3 ms |
| --- | ---: | ---: | ---: |
| 1,000 passengers retry, drivers finish after lost replies | 390 | 428 | 403 |
| 1,000 drivers race for one booking | 85 | 95 | 88 |
| One driver competes for 1,000 trips | 126 | 136 | 123 |
| Whole file | 923 | 981 | 945 |

## PostgreSQL (`npm run test:postgres`)

One run: 6,000 due calls expired by two competing workers with locked reservation recovery in **982 ms**. Pool saturation test: 4 connections, 64 waiting, excess work rejected and queued reads drained.

## Not measured

Page launch and readiness, `setData` frequency and payload size on device, map update rate, battery, WebSocket fan-out under real network conditions, and PostgreSQL plans on production-sized data. These need WeChat DevTools' performance panel, a device and staging.

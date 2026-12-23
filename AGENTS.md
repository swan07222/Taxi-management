# Repository Guidelines

## Project Structure & Module Organization

- `frontend/miniprogram/` contains the passenger and driver pages, components, and services for WeChat. `frontend/admin/src/` contains the Vue 3 staff console.
- `backend/cloudfunctions/` houses the `orders` and `admin` APIs. Group modules by feature inside each function (`booking/`, `account/`, `people/`, `trips/`), with shared helpers in `core/`. The WebSocket gateway lives in `backend/realtime/`. Add numbered PostgreSQL migrations under `backend/database/`, following `023_driver_blocks.sql`.
- `shared/` holds TypeScript contracts, domain rules, public artwork in `assets/`, and audio in `media/`. Edit shared server code in `backend/common/`. The build runs `scripts/sync-packages.cjs` to copy these sources into each deployment package's ignored `shared/` folder. Avoid editing generated copies.

## Build, Test, and Development Commands

Use Node.js 24 to match CI. From the repository root, run `npm ci`, then `npm ci --prefix <path>` for each of `frontend/miniprogram`, `frontend/admin`, `backend/cloudfunctions/orders`, `backend/cloudfunctions/admin`, and `backend/realtime`.

- `npm run build:wechat` packages TDesign and compiles the Mini Program. Open the repository root in WeChat Developer Tools to try the offline demo.
- `npm --prefix frontend/admin run dev` starts the staff console after you configure its API endpoint.
- `npm run verify` checks formatting and lint, prepares components, runs tests, type-checks server code, and builds the console. Run it before committing.

## Coding Style & Naming Conventions

Use strict TypeScript for the Mini Program and shared modules. Follow the existing CommonJS style in cloud functions and tests. Use camelCase for functions and PascalCase for Vue components, such as `OrderDetail.vue`.

Run `npm run format` for Prettier and `npm run lint` for ESLint. Use two spaces, single quotes, LF endings, and no semicolons. Prettier targets 110 columns.

## Testing Guidelines

Add regression cases in `tests/*.test.cjs` using `node:test` and `node:assert/strict`. Name files by behavior, such as `driver-rules.test.cjs`. Run `npm test` to rebuild and execute the suite. Use `npm run test:postgres` with PostgreSQL 16 for database changes. CI sets no coverage percentage. See [the coverage matrix](docs/coverage-matrix.md) for manual checks and gaps.

## Commit & Pull Request Guidelines

Start commit subjects with an imperative verb, as in `Fix out-of-order route points`. In pull requests, describe the affected workflows, link related issues, report verification results, and include screenshots for UI changes.

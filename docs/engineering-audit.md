# Engineering review

The baseline was the working directory, including 366 existing Git changes and untracked paths. The review prioritized transaction correctness and access controls, then repeated database work, client lifecycle failures and release tooling. The original verification suite passed 112 tests. The local PostgreSQL fixture also passed before edits.

## Current project structure

```text
JinDalLai/
├── frontend/
│   ├── miniprogram/       native pages, components, device services and simulator
│   └── admin/             Vue staff console
├── backend/
│   ├── cloudfunctions/    orders and admin APIs
│   ├── common/            server contracts and PostgreSQL adapter
│   ├── realtime/          WebSocket gateway and Dockerfile
│   └── database/          migrations, grants and consistency checks
├── shared/
│   ├── domain/            dispatch and driver application rules
│   ├── contracts/         order API types
│   └── assets/            public branding
├── deployment/            deployment and recovery instructions
├── scripts/               build, packaging and integration tools
├── tests/                 regression, workflow and load tests
└── docs/                  operator and engineering guides
```

The [build](../scripts/sync-packages.cjs) supplies each standalone package with the files it needs. Only the canonical modules are versioned. The mobile UI and server now share driver application validation. The server validates each submitted request independently.

The icon build now ships 36 of the original 204 variants. The template test covers the dynamic sound controls and night mode. With the same fixture settings the staged client source fell from 633,860 to 592,486 bytes (6.5%). This measures source files before WeChat compression.

## Original review findings and implementation

- The staff service mixed authentication, analytics, list projection and seven mutations. Separate modules now own these operations. The transaction still verifies the current role and session revision before each write and includes its audit insert. Staff lists fetch only required columns. Driver rows include the previously missing creation time for the review screen and pagination cursor.
- The orders entry point delegated most work but embedded feedback, history and driver alert logic. Account operations and fleet operations now own those paths. Shared contracts own the China business-day boundary and the action allowlist used for logging.
- Dashboard reads could observe different commits. All counts now use one statement snapshot with bound predicates. Cleanup previously issued an update per row. It now updates one bounded batch at a time under the account generation check and verifies row ownership in SQL. No schema or migration changes were needed.
- Login, location and socket work could outlive the page or server. Tests cover late SMS replies, denied background tracking and shutdown while awaiting ticket claims. Staff requests reject redirects and stale successful responses. Geocoding has an absolute deadline. Validation rejects invalid calendar dates, out-of-range database settings and opaque staff origins.
- Removed redundant read, count and offer-removal wrappers, an unused comparison operator and a redundant component traversal. Shared artifacts remain in deployment roots because they ship independently. Dynamic icon variants, the local backup, lockfile pins and user assets were retained. No dependency was verified safe and unnecessary to remove. The optional browser runner used an isolated, temporary Playwright installation.
- Release staging excludes hidden files, local JSON overrides, unsupported file types and symlinks. Tests dispose of their own fixture copies. Regenerating icons updates changed files without deleting the asset directory.

## Measurements

| Local workload | Before | After |
| --- | ---: | ---: |
| SQL statements for an uncached dashboard, excluding session checks | 9 | 1 |
| UPDATE statements to anonymize 20 feedback rows | 20 | 1 |
| Formatting 10,000 timestamps, median of six runs | 578 ms | 18.5 ms |
| Vite main JS chunk, gzip | 78.25 kB | 78.52 kB |

A recording client counted calls through the actual repository. These are statement counts, not estimates of database latency. The formatter benchmark ran the console display function on Node 24.15.0 with timestamps starting at 1700000000000 ms and increasing by 1234567 ms. It excludes network and spreadsheet generation. The earlier implementation constructed locale formatters repeatedly. Tests compare the output with the original formatting at date boundaries. The small bundle increase accompanies the additional client checks. No production throughput or end-to-end latency improvement was measured.

## Verification and follow-up

- Local verification passed with 122 tests, Prettier, ESLint, TypeScript, server JavaScript checks, Vue type checking and the Vite build. Deployment copies matched their sources. Native component simulation and the intercepted Chromium console workflow passed, including role restrictions and workbook download.
- PostgreSQL 16.3 passed the temporary loopback suite, including restricted roles, concurrent reservations, multi-batch anonymization, committed WebSocket events, expiry of 6,000 calls and backup restoration. The local suite simulates Redis and SMS.
- All six manifest dependency sections and installed direct versions matched their locks. Automatic approval review blocked the registry advisory request because it would disclose package names and versions. An authorized advisory scan remains outstanding. The locks mark glob, request, har-validator and uuid 3 as deprecated transitive packages. Review compatible upstream releases of the export and CloudBase dependencies before considering overrides.
- Use isolated test identities with the explicit development SMS log provider. That provider still prints development verification codes by design. Production preflight requires the HTTPS gateway and rejects test credentials. Keep server secrets outside the client configuration.
- Run the PostGIS and Redis CI job, then validate real WeChat privacy prompts, background location, provider delivery and failover on staging devices. Compare query plans and tail latency there under representative traffic. No deployment, live database change or physical-device test was performed.

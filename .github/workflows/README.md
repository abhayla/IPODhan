# GitHub Actions Workflows

This directory contains the CI/CD workflows for the IPODhan project.

## Workflows

### Deploy Linux (`deploy-linux.yml`)

The **only** production deploy path. Runs on the `linux-vps-ipodhan` self-hosted runner and
ships to the Linux VPS `72.61.240.224`. Prod deploys are an explicit `workflow_dispatch`;
a push to the staging path deploys the staging slot only.

> The Windows-era deploy (`deploy.yml`) and its four `vps-*.yml` maintenance workflows were
> retired on 2026-08-21 (T-252) and moved to `.github/workflows-disabled/`, which GitHub does
> not read. See that folder's README for what they did and how to restore one.


### Schema readings (`schema-readings.yml`)

Manual, **read-only**. Runs inside the release a slot serves (`slot=staging|prod`) and prints
the bare `assert-schema-drift.ts` reading (no gated suppression) plus the four row-key
collision counts that PR #1523's migration prechecks, in a READ ONLY transaction.
It refuses if the connected database is not the slot's (`ipodhan_staging` / `ipodhan`).

### Provenance readings (`provenance-readings.yml`)

Manual, read-only. For up to 8 IPO slugs it prints the stored `ipos` and `ipo_details`
rows and every `field_sources` row (which source wrote each value, when, and the value
it replaced) from the chosen slot's database, inside one READ ONLY transaction that is
rolled back. Use it to find the cause of a wrong stored value before fixing its class.

### Stored document copies (`document-copies-read.yml`)

Manual, read-only. For up to 8 sha256 fingerprints it prints the server's stored copy of that offer
document, base64, into the job log, only when the file's bytes have that fingerprint. Used by
`scripts/ci/live-value-check.py` for documents a cloud session cannot download; the script deletes the
run's logs after reading them. No database, no write.

### Subscription exchange readings (`subscription-exchange-readings.yml`)

Manual, read-only (`slot=staging|prod`, default prod). For every OPEN IPO it reads the live
subscription at NSE and BSE from the VPS runner, with the served release's own readers, and prints
total and each category beside what the slot's public API shows, with both times. NSE is the
reference (both books). BSE's table is its own book only, so it judges only a BSE-only figure. For an
NSE SME it also prints NSE's raw category rows and which part of the market-maker rule (OD-277)
held. No database, no secret, no write.

### Listing existence readings (`listing-existence-readings.yml`)

Manual, read-only (`slot=staging|prod`, default prod). Lists every LISTED IPO that rests on the 30-day
rule alone (the floor check `d_listed_by_aged_rule_only`: no listing price, no exchange-stated listing
date) and looks each up in the NSE equity masters and the BSE scrip master, fetched from the VPS runner.
Prints FOUND_ON_EXCHANGE, UNDETERMINED_AMBIGUOUS_MATCH (an exchange key matched several rows), FOUND_CONFLICT (a hit names another company or has an impossible listing date), NOT_FOUND_ON_NSE_OR_BSE or UNDETERMINED (an exchange list was unavailable). A FOUND that rests only on a BSE hit is marked `unconfirmed_date_bse_only_or_nse_date_unparsed`.
Database read in one READ ONLY transaction that is rolled back; exchanges read with GET only.

### Repair documents of another IPO (`repair-foreign-documents.yml`)

Manual. Runs `scraper/scripts/repair-foreign-documents.ts` inside the release a slot serves.
`apply=false` (default) is a dry run: it lists each stored document whose printed CIN belongs
to another IPO (OD-177) and the values a repair would clear, and writes nothing. `apply=true`
needs `expect_db` to equal the connected database and `slugs` (the IPOs whose dry run was read, or `ALL`), clears those values (admin-held fields are
kept), reopens their plan rows so the next cycle re-asks, removes the document's receipts and
detaches the document. A prod apply runs only from a `release/prod-*` branch.

### Scraper run now (`scraper-run-now.yml`)

Manual, **staging only** (OD-178). Starts one scraper wake now for the chosen job (`data`,
`closed`, `live`, `price`, `opening`) with the same command cron runs, plus `SCRAPER_ON_DEMAND=1`
so that job's slot gates open for this one cycle (rows already tried in the current slot are
tried once more, and the weekend skip for closed and listed IPOs does not apply). If a cycle of that job is already running it
is skipped, never queued. The cycle runs detached; read it with `scraper-log-readings.yml`.

### Scraper log readings (`scraper-log-readings.yml`)

Manual, **read-only**. Prints the newest lines of a slot's scraper wake log
(`/var/log/ipodhan-scraper-wake-<slot>.log`) for one fixed topic (`ocr`, `fills`,
`final-subscription`, `errors`, `tail`), or for `python-env` which Python the scraper resolves and
whether it imports the OCR backend. No free-text input: the pattern comes from a fixed
list, so a session without SSH can read a real-data proof from the log.

### Web log readings (`web-log-readings.yml`)

Manual, **read-only**, same design for the web app (`ipodhan-web` / `ipodhan-web-staging` in pm2).
Topics: `process` (status, restarts, uptime, memory, log paths; never the env), `errors`, `database`
(connection, timeout, pool, deadlock lines), `health`, `tail`. Added after the 14 Dec 2026 08:10 IST
prod 500s, which no workflow could trace.

### Admin machine-token readings (`admin-token-readings.yml`)

Manual, **read-only**. Proves what the scraper's `ADMIN_API_TOKEN` may and may not do (PRs 1922 and 1926): the
rule-editing admin writes (`update-field`, `update-field-record`, `overrides`, `rank-rules`) must answer 403 to it,
`revalidate` (empty slug list) and `scraper/status` must answer 200, and the same write with no token must answer 401.
The token is read from the slot's web env file on the runner (it is not an Actions secret), is never printed and never
on a command line; every refused write is sent with an empty body. `scraper-log-readings.yml` topic `write-gate` prints
the shadow write-gate exit summary and any `RANK_RULES_UNAVAILABLE` line, and topic `extraction-blocked` prints the `extraction_blocked[...]` lines that name the IPOs whose document extraction was blocked.

### DB connection readings (`db-connection-readings.yml`)

Manual, **read-only** (one READ ONLY transaction, rolled back). Prints the app role's `rolconnlimit`, the
server `max_connections` and the live sessions grouped by database, client address, application name and
state. Prod, staging, both scrapers, tests and PC tunnels all connect as one role, so its per-role limit is
shared; prod web logged `too many connections for role "ipodhan_app"` at 08:10 IST on 14 Dec 2026. Does not
take the deploy lock, so it can run during an incident. The connection URL is never printed.

### PR Gate (`pr-gate.yml`)

**Triggers:**
- On every pull request to `main` (no path filters, no manual step needed)

The only automatic check in this repo. Deliberately narrow — lint, type-check,
and unit tests only — to stay fast and avoid GitHub-hosted Actions minutes
costs. This is the check to require once branch protection / required status
checks are available (private free-plan repos don't support them yet); until
then, treat "wait for this to go green before merging" as the enforcement
mechanism.

### CI Workflow (`ci.yml`)

**Triggers:**
- Manual only (`workflow_dispatch`) — GitHub Actions tab, "Run workflow".
  Previously ran on every push/PR to `main`, but that consumed GitHub-hosted
  Actions minutes and tripped the account's billing block. Runs the full
  suite (lint, type-check, unit, E2E, Lighthouse, build) — heavier than
  `pr-gate.yml`.

**Jobs:**
1. **Checkout code** - Checks out the repository
2. **Setup Node.js 20** - Installs Node.js 20 with npm caching
3. **Install dependencies** - Runs `npm ci` for reproducible builds
4. **Run lint** - Executes ESLint checks (`npm run lint`)
5. **Run type-check** - Validates TypeScript types (`tsc --noEmit`)
6. **Run unit tests** - Executes Vitest unit tests (`npm run test:unit`)
7. **Install Playwright browsers** - Installs required browsers for E2E tests
8. **Run E2E tests** - Executes Playwright E2E tests (`npm run test:e2e`)
9. **Build** - Builds the Next.js application (`npm run build`)
10. **Upload test results** - Uploads test artifacts on failure

**Performance Optimizations:**
- **npm caching** - Caches `node_modules` based on `package-lock.json` hash
- **Dependency caching** - Uses `cache-dependency-path` for monorepo support
- **Artifact upload on failure** - Only uploads test results/reports when tests fail

**Required Checks:**
Not enforced by GitHub — this is a private repo on the free plan, which does
not support branch protection / required status checks. `pr-gate.yml` runs
automatically on every PR; treat waiting for it to go green before merging as
the enforcement mechanism until the plan/visibility changes.

**Execution Time:**
- Target: <5 minutes (with caching)
- First run: 3-7 minutes (no cache)
- Subsequent runs: 2-4 minutes (with cache)

**Artifacts:**
- `test-results/` - Playwright test results (retained for 7 days on failure)
- `playwright-report/` - HTML test report (retained for 7 days on failure)

## How to Use

### Testing Locally
Before pushing, ensure all checks pass locally:
```bash
cd web
npm run lint
npx tsc --noEmit
npm run test:unit
npm run test:e2e
npm run build
```

### Viewing CI Results
1. Navigate to the **Actions** tab in GitHub
2. Select the workflow run for your PR/commit
3. Expand each step to see detailed logs
4. Download artifacts (test results/reports) if tests fail

### Debugging Failures
If CI fails:
1. Check the failed step in the workflow logs
2. Download test artifacts (if available)
3. Reproduce the failure locally using the same commands
4. Fix the issue and push again

## Workflow Status Badge

To add a status badge to your README:
```markdown
![CI Status](https://github.com/YOUR_ORG/IPODhan/actions/workflows/ci.yml/badge.svg)
```

## Future Enhancements
- Add coverage reporting with Codecov/Coveralls
- Add deployment workflows (staging/production)
- Add release automation
- Add dependency security scanning (Dependabot)
- Add performance regression testing

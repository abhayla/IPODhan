# Checks and alerts (M-CHECKS)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P8. Read this first, then open only the ranges you need.

## Purpose
Detection only: audits, nightly floor, reference-diff guard, monitors and owner alerts. They report wrong values; they never fix them.

## Key files and entry points
- Root scripts: audit:prod, audit:coverage (--gate), audit:substance, audit:reference, audit:data (coverage then prod), audit:schema-drift
- scripts/audit-detection-floor.mjs (nightly floor; floor-reading.yml 23:30 UTC reads state/floor/<date>.txt written by scripts/vps-data-audit-cron.sh)
- scripts/audit-reference-diff.mjs + .github/workflows/reference-diff-guard.yml (400-day comparison)
- scraper/src/services/*-monitor.ts (price-job-stall, deploy-drift, freshness, selector-degradation, live-slot-miss ...)
- alerting-service.ts:27; owner-notify.ts:71-126; step-ledger.ts:28; scraper-failure-tracker.ts:29

## Decisions
None logged yet.

## Gotchas
- Floor reading is read-only; if the VPS cron is not installed the signal is unmeasured, not green.
- Resolve a failure count to identities before reporting it (signal-ownership skill).
- Owner notifications are fail-open (notifier-integration rule).

## Tests
`cd scraper && npx vitest run --config vitest.config.ts tests/unit/services/owner-notify.test.ts tests/unit/services/step-ledger-recorders.test.ts`; gates: `npm run audit:data` after a deploy

# Config and deploy (M-CONFIG)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P9. Read this first, then open only the ranges you need.

## Purpose
Feature flags, per-server switches, manifests and the deploy workflow. Defaults are off; slot-aware flags are on in staging and off in prod.

## Key files and entry points
- scraper/src/config/feature-flags.ts:64 slotAwareFlagDefault, :98 FEATURE_FLAGS; web/lib/config/feature-flags.ts:55
- scraper/src/config/switchover.ts (validated at startup, index.ts:1490); field-manifest-loader.ts; download-allowlist-loader.ts
- scraper/src/utils/python-bin.ts:13 (PYTHON_BIN set per slot venv)
- web/lib/db/index.ts:41 resolveWebPoolSize; connection-retry.ts:205
- .github/workflows/deploy-linux.yml (workflow_dispatch only), release-preflight.yml; scripts/deploy-linux.sh, scripts/deploy/{preflight-gate,final-review-gate,effective-flags}.mjs

## Decisions
None logged yet.

## Gotchas
- An explicitly empty env value fails closed to false, not to the slot default (feature-flags.ts:64-82).
- ENABLE_DRHP_EXTRACTION is read inline at scraper/src/index.ts:1922, and the write-gate flags are read from env in door-enforcement.ts: check for a second reader before assuming a flag's reach.
- A window dispatch refuses slot=prod; prod deploys only from a frozen release branch.

## Tests
`bash scripts/tests/deploy-linux.test.sh`; `node --test scripts/deploy/tests/`; `cd scraper && npx vitest run --config vitest.config.ts tests/unit/config`

---
name: production-deployment
description: >
  Holds IPODhan's production and deployment facts: release rules and their amendments, serving target, deploy workflow, branching, CI coverage, database host, retired paths, commit and local PR gates.
paths: [".github/**", "scripts/**", "docs/ops/**", "docs/09-deployment/**", "docs/OPERATIONS_RUNBOOK.md", ".claude/skills/windows-deployment-expert/**", "web/drizzle/**", "packages/shared/src/db/**", "packages/shared/package.json"]
version: "1.0.0"
---

# Production and deployment

<!-- Moved verbatim from CLAUDE.md (E-claude-md-size, 16 Dec 2026) so it loads on demand instead of on every turn. -->

## Production & Deployment

- **Release rule amended 2026-12-13 (OD-186):** a fix is released to production once proven on staging under the
  measured gate in OD-186 (comparison no worse than production, audits clean). OD-193 (2026-12-13) removed the fixed
  window and the one-a-day cap: release as soon as the gate passes, at any hour (temporary, until the data is correct
  and the app is stable).
  The text below is the earlier rule, kept as history where it says "once".
- **Release rule (owner, 2026-09-30, OD-146):** finish ALL implementation work, merge it, deploy it to staging and test
  everything there; deploy production ONCE, with everything together, only after everything works on staging. No
  partial releases and no alternative orders proposed. Rule: `.claude/rules/staging-is-the-release-gate.md` R0.
- **Serving target (since the 2026-08 migration):** Linux VPS `72.61.240.224` — nginx + PM2
  (`ipodhan-web` cluster x2, `ipodhan-scraper` one-shot on cron), behind Cloudflare.
- **Deploy:** GitHub Actions `deploy-linux.yml` (`workflow_dispatch` only, `slot=staging|prod`), on the
  `linux-vps-ipodhan` self-hosted runner. A merge to `main` never deploys anything; staging deploys
  come from VPS-cron windows (`mode=window`) or a manual dispatch.
- **Branching (owner rule 2026-09-05):** prod deploys ONLY from a frozen `release/prod-<date>` branch
  (`--ref release/prod-<date> -f slot=prod -f ref=<sha> -f final_review=<release row>@<sha12>`, the pointer the S2 final check prints); `main` is never frozen and feeds staging.
  SSOT: `docs/ops/branching-model.md`; rule: `.claude/rules/branching-model.md`.
- **CI: what runs automatically.** On a PR: `pr-gate.yml` (code PRs; lint, type-check, unit tests plus
  dozens of named repo gates — migration journal/snapshot chain, write ratchet, module boundaries, design
  traceability, `detection-change-gate`, `python-tests` for hooks, `web-build`), `secret-scan.yml`, and
  `docs-gate.yml` (docs-only PRs). On push to `main`: `main-gate.yml` (lint:ci + unit + registry check).
  `ci.yml`, `test.yml` and `prod-verify.yml` are `workflow_dispatch`-only — full integration/E2E do NOT
  run automatically; dispatch them or run the suites locally for non-trivial changes.
- **A new file under `scripts/tests/` is not run by CI** unless `pr-gate.yml` names it — the gate lists
  test files explicitly. Grep `pr-gate.yml` for your file before trusting a green check.
- **CI skips a CONFLICTING PR entirely** (zero runs). No checks on a PR means rebase it, not "CI broken".
- **Database host:** the Windows VPS `103.118.16.189` still runs PostgreSQL 16 (and the Redis
  instance AlgoChanakya uses). The app connects to it remotely as the least-privilege role
  `ipodhan_app`; the `postgres` superuser is **localhost-only** and its password was rotated
  (T-252, 2026-08-21). A nightly Windows scheduled task `IPODhan-DB-Backup` (02:00 IST) dumps,
  restore-verifies, and copies the dump offsite to the Linux box.
- **Retired:** the Windows deploy path. `deploy.yml` and the four `vps-*.yml` workflows now live
  in `.github/workflows-disabled/` (inert — GitHub only reads `.github/workflows/`); the Windows
  runner `windows-vps-ipodhan` is stopped. Windows-era runbooks under `docs/` and
  `.claude/skills/windows-deployment-expert/` describe that retired path — read them as history.
- **Commit gate (husky pre-commit):** staged-secret scan → workflow-file ASCII check → lint-staged
  (`tsc --noEmit` on `web/**` only). Nothing type-checks `scraper/` or `packages/shared/` at commit time.
- **Local PR gate (`npm run gate:local`, run-discipline B3):** runs `pr-gate.yml`'s own steps, read from the
  workflow, for the trees the branch touched (merge-base with `origin/main`..HEAD); DB/service steps are printed as
  CI-only, `next build` only with `--full`. Re-run one failure: `--only <regex>`. Optional pre-push hook, off by
  default: `git config ipodhan.localGate true` (skip once: `LOCAL_PR_GATE_SKIP=1 git push`).
- **Shared package must be compiled before web/scraper builds:** `cd packages/shared && npx tsc` — CI verifies `dist/db/schema.d.ts` exists. If types from `@ipodhan/shared` seem stale locally, rebuild it.

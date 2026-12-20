# 5 Wealths portfolio context

This repo is one project inside Abhay's 5 Wealths portfolio. **Before any strategic, scoping or governance work, use the Read tool to load `./5W-CONTEXT.md`, `./5W-PRINCIPLES.md` and `./5W-GLOSSARY.md`, in that order** (portfolio, boundary rule and cross-reference protocol; the four principles; decoded shorthand). They are read on demand, not @-imported every turn, to save tokens; their text is unchanged.

**Boundary reminder (non-negotiable):** Never write into `D:\Abhay\VibeCoding\5Wealths\` from this repo. Strategic decisions surfaced here get captured as `TODO(5W):` notes; Abhay carries them across in a separate 5 Wealths session.

**The four principles (immutable, full text in `5W-PRINCIPLES.md`; a violation is a blocker, not a nit):** (1) permanent, productized solutions only, never a patch or hard-coded value just for Abhay; (2) every schema, auth and report path works for user #2 from day one, with `user_id` foreign keys from the first migration; (3) automate: fetch, calculate or infer before asking a user; (4) one canonical home per fact, other systems query it and never copy it, new information is propagated, and any unavoidable cache has a refresh strategy. If Abhay asks for a quick fix that violates these, push back.

---

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Quick Reference

**Commands (root proxies dev/dev:scraper/scraper:nse/lint/build/test:unit + the audit:* scripts — the rest run from web/):**
```bash
# Development
npm run dev                    # Next.js dev server (port 3000, Turbopack; web/ has dev:webpack fallback)
npm run dev:scraper            # Scraper in dev mode

# Testing
npm run test:unit              # Unit tests (<10s)
cd web && npm run test:integration   # Integration tests (requires DB + Redis; web/ only)
cd web && npm run test:e2e           # E2E tests with Playwright (web/ only)

# Single test
cd web && npx vitest run tests/unit/path/to/test.test.ts
cd web && npx playwright test tests/e2e/path/to/test.spec.ts

# Database (from web/)
npm run db:generate            # Generate migration from schema changes
npm run db:migrate             # Apply migrations
npm run db:studio              # Drizzle Studio GUI (port 4983)
npm run seed:force             # Seed database (truncates first)

# Code Quality
npm run lint && npm run build

# Scraper (from scraper/)
npm start                      # NSE ONLY (no --source flag defaults to nse; root `scraper:nse` is this)
npm run start:all              # Every source once (--source=all, the production cycle)
npm run start:bse              # Single source; valid --source= values: nse | bse | chittorgarh | all
                               # (scraper/src/config/runnable-sources.ts; moneycontrol/fallback/api and gmp (OD-172) were retired)
# No separate cron scheduler entrypoint. Production cadence = `tsx src/index.ts --source=all`
# under pm2, woken every 30 min; due-step logic lives in scraper/src/scheduler/due-step-cycle.ts.
cd scraper && npx vitest run tests/unit/path/to/test.test.ts  # Single scraper test (tiers/configs: .claude/rules/scraper-test-layout.md)

# After any deploy run BOTH audits (full list of audit:* and repo-level gate commands: .claude/rules/repo-commands.md)
npm run audit:data                   # audit:coverage (--gate) + audit:prod — run this, not audit:prod alone
cd web && npm run test:prod-verify   # Browser-level Playwright sweep of prod routes (console errors, blank pages)
cd web && npm run lint:ci            # The lint gate CI actually runs (scripts/lint-ci-gate.mjs), not bare eslint
npm run docs:verify                  # adding an OD row to the spec? bump EXPECT.decisions in scripts/ops/build-plan-board.mjs first
```

**Critical Rules:**
- **Schema**: Edit ONLY `packages/shared/src/db/schema.ts` (single source of truth)
- **Services/Server Components**: Use repositories directly, NEVER HTTP API calls
- **Repositories**: Extend `BaseRepository` for automatic caching
- **Slugs**: Use `generateIPOSlug()` from `@ipodhan/shared/utils/slug`
- **GMP**: never on any public page or API (OD-172, SEBI advisory); the InvestorGain GMP source is retired from public output

---

## Project Overview

IPODhan is an IPO information platform for Indian investors. Tech stack: Next.js 15 (App Router) + React 18, PostgreSQL 16 + Drizzle ORM, Redis, TypeScript, Tailwind CSS 4. (**README.md is stale — do not trust it.** It still claims Next.js 14 and a "Windows Server 2022 VPS" deployment that was retired in Aug 2026. `package.json` is authoritative for the stack; the Production & Deployment section below is authoritative for hosting.)

**Monorepo Structure (npm workspaces: web, scraper, packages/*):**
```
IPODhan/
├── packages/shared/                  # @ipodhan/shared - used by both web & scraper
│   └── src/db/schema.ts              # DB schema (~43 tables) - SINGLE SOURCE OF TRUTH
│       (also: repositories, services, utils, errors, types)
├── web/                              # Next.js app
│   ├── app/                          # Pages & API routes
│   ├── lib/repositories/             # Data access with caching
│   ├── lib/services/                 # Business logic
│   └── lib/cache/                    # Redis client & cache keys
└── scraper/                          # Multi-source data scraping service (ESM, tsx)
```

---

## Architecture patterns and troubleshooting

The six critical patterns (schema single source of truth, repository pattern, service layer, cache keys, slugs, scraper multi-source priority), the API route pattern and the common-troubleshooting table live in skill `architecture-patterns-reference` (must-dos stay in `.claude/rules/architecture-patterns.md`); the rule loads when you open files under `web/`, `packages/shared/` or `scraper/`. The four Critical Rules above always apply. Two traps worth knowing without opening it: `web/lib/db/schema.ts` is a STALE legacy copy (edit `packages/shared/src/db/schema.ts`), and every `pg.Pool` needs `options: '-c timezone=UTC'` plus `configureUtcTimestampParsing()`.

---

## Production & Deployment

Full text (release-rule history, CI coverage, database host, retired Windows path, commit and local PR gates): `.claude/rules/production-deployment.md` (loads when you open workflows, `scripts/**`, `docs/ops/**` or migrations). The facts every session needs:

- **Release rule (OD-186, OD-193, 2026-12-13):** a fix is released once proven on staging under the measured gate in OD-186; no fixed window and no one-a-day cap (temporary). Earlier OD-146 "deploy once, all together" is history. Rule: `.claude/rules/staging-is-the-release-gate.md`.
- **Serving target:** Linux VPS `72.61.240.224` (nginx + PM2, behind Cloudflare). **Deploy:** GitHub Actions `deploy-linux.yml` (`workflow_dispatch` only, `slot=staging|prod`); a merge to `main` never deploys. Staging deploys come from VPS-cron windows or a manual dispatch.
- **Branching (owner rule 2026-09-05):** prod deploys ONLY from a frozen `release/prod-<date>` branch with `final_review=<release row>@<sha12>`; `main` is never frozen and feeds staging. SSOT: `docs/ops/branching-model.md`; rule `.claude/rules/branching-model.md`.
- **CI traps:** CI skips a CONFLICTING PR entirely (no checks means rebase, not "CI broken"); a new file under `scripts/tests/` is not run unless `pr-gate.yml` names it; full integration/E2E do not run automatically; run `npm run gate:local` before pushing.
- **Shared package must be compiled before web/scraper builds:** `cd packages/shared && npx tsc`.

---

## Key Documentation

- `docs/design/data-sourcing-pull-model.md` - **the requirements spec (SSOT)** for data sourcing; decision
  log in §0.0.1 (OD rows). Grep it by the subject's key terms before recommending anything.
- `docs/design/pull-model-completion-state.md` - built / partial / not-built inventory; no prod deploy
  while it lists anything partial (`.claude/rules/staging-is-the-release-gate.md`)
- **Admin data editing** (owner's IPO-correction feature): spec **§9** of `data-sourcing-pull-model.md`,
  decisions OD-102..OD-122 (item 36). Partly built and on staging (`web/app/admin/`); check item 36 in
  `pull-model-completion-state.md` for what is left, and read §9 before any admin work.
- `docs/design/findings.json` - proven research findings (F-ids); `docs/reviews/failure-classes/` +
  `docs/reviews/detection-checks/` - one JSON per defect class / check, aggregates regenerated by
  `scripts/build-detection-registry.mjs` (see `docs/reviews/README.md`)
- `docs/design-system.md` - the one home of colours, fonts, radius and the `.ds-*` blocks (`web/app/globals.css`, `web/app/layout.tsx`); `scripts/ci/check-design-tokens.mjs` blocks raw hex/fonts elsewhere
- `docs/ops/prod-ops-recipes.md` - staging/prod read and repair recipes
- `docs/02-architecture/backend-architecture.md` - 3-layer architecture
- `docs/05-caching/CACHING_STRATEGY.md` - Cache patterns
- `docs/16-database/SCHEMA_MANAGEMENT.md` - Schema workflow
- `docs/16-database/screen-table-database-field-mapping.md` - UI to DB field mapping

---

## Performance Targets

API p95 < 500ms (p99 < 1000ms) · LCP < 2.5s · DB queries p95 < 100ms · cache hit rate > 80% · 1000 concurrent users.

<!-- hub:best-practices:start -->

<!-- PROTECTED SECTION — managed by claude-best-practices hub. -->
<!-- Do NOT condense, rewrite, reorganize, or remove.          -->
<!-- Any /init or optimization request must SKIP this section.  -->

## Rules for Claude

0. **Mobile-first (owner, 2026-12-12)**: most readers are on phones. Every UI change must work at 360x800, tablet 768 and desktop: no horizontal page scroll, tap targets of at least 44px, readable text, wide tables fit or scroll inside their own box. Prove it in Playwright, one screenshot per viewport per changed page; a PR that changes no page takes none. Full bar: `.claude/rules/mobile-first-ui.md`.

0b. **Root cause first (owner, 2026-12-13, OD-187)**: fix a data defect in the live path (scraper, consolidator, matrix, scheduled job) so a new IPO is right with no tool run; a repair of stored rows is only the follow-up. State `Fix kind: LIVE-PATH | REPAIR | BOTH` in the PR. Reviewers reject output-only fixes. The 400-day comparison runs once per release train on staging, never per PR. Full rule: `.claude/rules/root-cause-first.md`.

1. **Bug Fixing**: Use `/fix-loop` or `/fix-github-issue`. Start by writing a test that reproduces the bug, then fix and prove with a passing test.
1b. **Independent review (owner, OD-200, v2.0.0)**: every non-exempt PR GROUP (1-3 related PRs) that changes data, reader-visible output or security gets ONE Opus review of the combined diff before it is marked ready; test-only and script-only PRs get a script check (`Review: SCRIPT @ <sha>`), no AI review; every prod release gets ONE release review at least 2 h before the cut; mechanical items go through `scripts/ci/review-mechanical.mjs`, never Opus. Tier 1 PRs carry a `Self-check`. Full rule: `.claude/rules/independent-review.md` (loads on review files); entry point: skill `release-and-review-gates`.

2. **Rules and skills**: global rules (always loaded, kept short): `core-behavior`, `git-and-pr-gates`, `data-fix-discipline`, `safety-never-items`, `root-cause-first`. Everything else loads on demand: path-scoped rules in `.claude/rules/` load when you open matching files; procedural rules are skills (`claude-behavior`, `decision-authority`, `defect-fix-contract`, `engineering-roles`, `git-collaboration`, `signal-ownership`, `spec-verified-recommendations`, `supervisor-verification`, `prompt-enhance-pipeline`, `release-and-review-gates`). Where each old rule went: skill `rules-map`. Browse with `ls .claude/rules/ .claude/skills/`.

## Claude Code Configuration

The `.claude/` directory holds the project's skills, agents and rules (`ls .claude/<dir>` for the current set).

<!-- hub:best-practices:end -->

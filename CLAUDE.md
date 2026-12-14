# 5 Wealths portfolio context — READ FIRST

This repo is one project inside Abhay's 5 Wealths portfolio. Before doing any strategic, scoping, or governance work in this session, read the three files below in order. They explain the portfolio, the boundary rule, the immutable principles, and the glossary used across all of Abhay's projects.

@./5W-CONTEXT.md
@./5W-PRINCIPLES.md
@./5W-GLOSSARY.md

**If the @-import syntax is not honored by your client (e.g., not running inside Claude Code), use the Read tool to load the three files manually before proceeding:**

- `./5W-CONTEXT.md` — what 5 Wealths is, where it lives, the L-042 boundary rule, cross-reference protocol
- `./5W-PRINCIPLES.md` — the four immutable principles (productize, scale, automate, continuously update)
- `./5W-GLOSSARY.md` — decoded shorthand (entities, regulators, sister projects, terms)

**Boundary reminder (non-negotiable):** Never write into `D:\Abhay\VibeCoding\5Wealths\` from this repo. Strategic decisions surfaced here get captured as `TODO(5W):` notes; Abhay carries them across in a separate 5 Wealths session.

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

# Production verification (run BOTH after any deploy — see .claude/rules/repeatable-production-audit.md)
npm run audit:prod                   # Read-only API + data-integrity audit of live site (exit 1 = real failure)
npm run audit:data                   # audit:coverage (--gate) + audit:prod — run this, not audit:prod alone
npm run audit:substance              # Plausibility gate: absurd-but-rendering values (exit 1 = real failure)
npm run audit:schema-drift           # schema.ts vs live DB drift (the class that broke the T-330 staging deploy)
cd web && npm run test:prod-verify   # Browser-level Playwright sweep of prod routes (console errors, blank pages)
cd web && npm run lint:ci            # The lint gate CI actually runs (scripts/lint-ci-gate.mjs), not bare eslint

# Repo-level scripts and gates (run from root)
node --test scripts/tests/<name>.test.mjs         # scripts/ self-tests use node:test, not vitest
node scripts/build-detection-registry.mjs --check # detection registry aggregates not stale (CI gate)
cd scraper && npm run type-check:scripts          # the only type-check scraper/scripts gets
npm run docs:verify                               # regenerate rule index, registry, board; design-consistency check
                                                  # adding an OD row to the spec? bump EXPECT.decisions in scripts/ops/build-plan-board.mjs first
```

**Critical Rules:**
- **Schema**: Edit ONLY `packages/shared/src/db/schema.ts` (single source of truth)
- **Services/Server Components**: Use repositories directly, NEVER HTTP API calls
- **Repositories**: Extend `BaseRepository` for automatic caching
- **Slugs**: Use `generateIPOSlug()` from `@ipodhan/shared/utils/slug`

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

## Critical Architecture Patterns

### 1. Database Schema

All schema in `packages/shared/src/db/schema.ts`. Re-exported via `web/lib/db/index.ts`.

```typescript
// ✅ Correct imports
import { ipos, ipoStatusEnum } from '@/lib/db';
import * as schema from '@ipodhan/shared/db/schema';

// ❌ Wrong - web/lib/db/schema.ts is a STALE legacy duplicate. Never import or edit it.
import { ipos } from '@/lib/db/schema';
```

**Schema Changes:** Edit schema.ts → `npm run db:generate` → Review SQL → `npm run db:migrate`

### 2. Repository Pattern

All repositories extend `BaseRepository` for cache-aside pattern:

```typescript
export class IPORepository extends BaseRepository {
  constructor(
    protected db: NodePgDatabase<typeof schema>,  // schema from @ipodhan/shared/db/schema
    protected redis: Redis
  ) {
    super(db, redis);
  }

  async findBySlug(slug: string) {
    return this.getFromCache(getIPOBySlugKey(slug), async () => {
      // DB query
    }, CacheTTL.IPO_DETAIL);
  }
}
```

### 3. Service Layer (CRITICAL)

**Services and Server Components MUST use repositories directly:**

```typescript
// ✅ CORRECT
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';

export async function getData() {
  const redis = getRedisClient();
  const repo = new IPORepository(db, redis);
  return repo.findAll({ segment: ['MAINBOARD'] });
}

// ❌ WRONG - Never use API client in services/Server Components
import { apiClient } from '@/lib/api-client';
```

ESLint enforces this rule automatically.

### 4. Cache Keys

Defined in `web/lib/cache/cache-keys.ts` (pattern: `{entity}:{operation}:{identifier}`):
```typescript
export const CacheTTL = {
  IPO_DETAIL: 900,          // 15 min
  IPO_LIST: 900,            // 15 min
  IPO_LISTINGS: 300,        // 5 min - matches page ISR revalidation
  SUBSCRIPTION_LATEST: 300, // 5 min
  REFERENCE: 604800,        // 7 days (registrars, holidays, sectors)
  // ...see cache-keys.ts for the full list
};
```

### 5. Slug Generation

```typescript
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';
const slug = generateIPOSlug('XYZ Corporation Ltd'); // 'xyz-corporation-ltd'
```

### 6. Scraper Multi-Source Priority

The scraper runs three sources today (NSE, BSE, Chittorgarh); InvestorGain GMP is retired from public output by OD-172 (SEBI advisory), and GMP must never reappear on a public page or API; Moneycontrol and API_FALLBACK still exist as matrix labels and old orchestrator files but are not runnable. When sources conflict, the **field priority matrix** (`scraper/src/config/field-priority-matrix.ts`) decides per-field which source wins:

- Source priority order: `ADMIN` (manual override, always wins) > `DRHP` > `NSE` > `BSE` > `MONEYCONTROL` > `CHITTORGARH` > `API_FALLBACK` (`INVESTORGAIN_GMP` is retired by OD-172; the label stays only for historical rows)
- Each field can specify normalization (currency/date/company_name), confidence thresholds, and time-based rules (newest wins for real-time data like subscription)
- Each source has an **orchestrator** in `scraper/src/scrapers/` (prefer `*-v2.ts` versions); feature flags in `scraper/src/config/feature-flags.ts`
- Never write scraped data directly to the DB bypassing the consolidation/priority logic

---

## API Route Pattern

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';

export async function GET(request: NextRequest) {
  try {
    const redis = getRedisClient();
    const repo = new ResourceRepository(db, redis);
    return NextResponse.json({ success: true, data: await repo.findAll() });
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
```

---

## Common Troubleshooting

| Error | Solution |
|-------|----------|
| `Can't resolve './schema'` | Use `@/lib/db` not `@/lib/db/schema` (the latter is a stale legacy copy) |
| Schema change has no effect | You edited `web/lib/db/schema.ts` (legacy duplicate) instead of `packages/shared/src/db/schema.ts` |
| `NodePgDatabase type error` | Import schema from `@ipodhan/shared/db/schema` |
| Zod version conflicts | Pinned to `^4.1.11` in root package.json overrides |
| Redis down | App auto-falls back to database |
| Tests failing | Run `npm run db:migrate`, check DB connection |
| A migration in `_gated/` "won't apply" | By design — `web/drizzle/migrations/_gated/` is destructive DDL kept OUT of `meta/_journal.json`. Apply manually after owner sign-off; adding it to the journal drops production columns. `_repair/` holds idempotent non-destructive fixes. |
| Timestamps off by 5h30m | A `new Pool(...)` missing `options: '-c timezone=UTC'`, or `configureUtcTimestampParsing()` not called before the first query. Every pool (web, scraper, scripts) needs both. |
| Scraper change committed but broken | Pre-commit type-checks `web/**` ONLY (`tsc --noEmit`); `scraper/` has `strict: false` and no commit-time type gate. Verify scraper changes by running its tests, not by trusting the commit. |

---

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
- `docs/ops/prod-ops-recipes.md` - staging/prod read and repair recipes
- `docs/02-architecture/backend-architecture.md` - 3-layer architecture
- `docs/05-caching/CACHING_STRATEGY.md` - Cache patterns
- `docs/16-database/SCHEMA_MANAGEMENT.md` - Schema workflow
- `docs/16-database/screen-table-database-field-mapping.md` - UI to DB field mapping

---

## Performance Targets

- API p95 < 500ms, p99 < 1000ms
- LCP < 2.5s
- DB queries p95 < 100ms
- Cache hit rate > 80%
- Support 1000 concurrent users

<!-- hub:best-practices:start -->

<!-- PROTECTED SECTION — managed by claude-best-practices hub. -->
<!-- Do NOT condense, rewrite, reorganize, or remove.          -->
<!-- Any /init or optimization request must SKIP this section.  -->

## Rules for Claude

0. **Mobile-first (owner, 2026-12-12)**: most readers are on phones. Every UI change must work at a 360x800 viewport and on desktop: no horizontal page scroll, tap targets of at least 44px, readable text, wide tables fit or scroll inside their own box. Prove it in Playwright with screenshots in the PR. Full bar: `.claude/rules/mobile-first-ui.md`.

0b. **Root cause first (owner, 2026-12-13, OD-187)**: fix a data defect in the live path (scraper, consolidator, matrix, scheduled job) so a new IPO is right with no tool run; a repair of stored rows is only the follow-up. State `Fix kind: LIVE-PATH | REPAIR | BOTH` in the PR. Reviewers reject output-only fixes. Full rule: `.claude/rules/root-cause-first.md`.

1. **Bug Fixing**: Use `/fix-loop` or `/fix-github-issue`. Start by writing a test that reproduces the bug, then fix and prove with a passing test.
1b. **Independent review (owner, 2026-12-14, OD-200)**: tier 1 changes (paths listed in the rule: scraper, shared, DB, auth, deploy, data-writing workflows, status and source rules) get a design review before code, which must name the check that will fail if it breaks on production; every non-exempt PR gets a diff check before it is marked ready; every prod release gets a scope review (S1, at least 2 h before the cut) and a final check (S2). A daily 07:30 IST red-team posts a scorecard per review type; every review writes a log record to the tracker `reviews/` collection; the three-day test ends 17 Dec. Reviewers are `.claude/agents/review-*.md`, dispatched with identifiers only. Rule: `.claude/rules/independent-review.md`.

2. **Rules**: Path-scoped rules live in `.claude/rules/` and auto-load via `paths:` frontmatter when matching files are opened. Browse with `ls .claude/rules/` — enumerating each rule here would cost ~4k tokens per session for zero enforcement benefit.

## Claude Code Configuration

The `.claude/` directory holds the project's skills, agents and rules (`ls .claude/<dir>` for the current set).

<!-- hub:best-practices:end -->

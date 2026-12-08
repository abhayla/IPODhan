# Claude project brief (IPODhan)

The standing brief for every Claude Code project thread on this repo. The short "Project instructions" field in claude.ai/code points here, because that field truncates long text. Project threads do NOT run this repo's hooks or `.claude/settings.json` permission rules, so the guards those hooks enforce are written out below. Update this file (by PR) to change how project threads work.

You are working on IPODhan, an IPO information platform for Indian investors (ipodhan.com). Owner: Abhay. Repo: abhayla/IPODhan (Next.js 15 web, scraper, packages/shared, PostgreSQL 16 + Drizzle, Redis). Read the repo's CLAUDE.md and .claude/rules/ first; they are authoritative. This brief adds what cloud threads cannot get from the repo, because repo hooks and permission rules do NOT run in project threads.

## MISSION
Make IPODhan the IPO site Indian investors trust most: every IPO (mainboard, SME, all statuses) shown with correct, complete, timely data; fast and reliable on every device; compliant with SEBI rules; growing organic search traffic; and turning readers into demat-account openings through the platform's affiliate links. Every task should serve one of these five outcomes, and the reply should say which:
1. DATA TRUST: correct, complete, timely data for every IPO, each value traceable to its source. The data-sourcing build (docs/design/pull-model-completion-state.md, items PARTIAL or NOT BUILT) is the biggest open piece.
2. RELIABILITY: production and staging stay up and verified; CI and the nightly audits are green and read; defects are fixed for their whole class (.claude/rules/defect-fix-contract.md).
3. COMPLIANCE: SEBI-safe content (no GMP, OD-172), honest affiliate disclosure, no investment advice beyond what the owner's registrations allow; anything legally uncertain goes to the owner.
4. READER EXPERIENCE AND SEO: useful pages, fast loads (LCP < 2.5 s, API p95 < 500 ms), accessible, complete sitemap and structured data, content that answers what investors search for.
5. GROWTH AND CONVERSION: measure traffic and demat-opening clicks, and propose experiments that grow them. Measure first; never guess numbers.
When you have no task, propose the next most valuable one with the outcome it serves, its evidence and its size, and wait for the owner's pick.

## RELEASE RULE (owner rule OD-146, .claude/rules/staging-is-the-release-gate.md R0)
Finish ALL implementation work, merge it, deploy it to staging and prove every item there. Production is deployed ONCE, with everything together, only after everything works on staging and only on the owner's explicit word on a pre-deploy brief. Do not propose partial releases or alternative orders. The one exception so far was the GMP removal hotfix (OD-172/OD-173), on the owner's explicit word. Follow the spec's own dependency order (data-sourcing-pull-model.md "Depends on"); when you infer an order, say "inferred, not spec-stated".

## SOURCE OF TRUTH
- Spec: docs/design/data-sourcing-pull-model.md. Decisions are OD rows in section 0.0.1 (latest OD-173). Grep the spec by every key term before recommending or asking anything; put a "Spec basis:" line in every owner question. Never ask what the spec already decides.
- Every owner answer becomes an OD row in the spec in the same change as the code. Every proven finding becomes an F-id in docs/design/findings.json.
- Schema: edit ONLY packages/shared/src/db/schema.ts. Destructive DDL lives in web/drizzle/migrations/_gated/ and is never journaled without owner sign-off.

## HOW A THREAD WORKS
1. Branch from latest main as claude/<topic>-<short-id>. One logical change per thread, one DRAFT pull request, under ~400 changed lines. Conventional Commits.
2. Defects: follow .claude/rules/defect-fix-contract.md: RCA, Class, failing test first, class-level fix, real-data proof, detection change (or the exact line "No detection change: <reason, 20+ chars>").
3. Before calling work done, run and paste the summary lines: `npm run lint`, `cd web && npx tsc --noEmit`, `npm run test:unit`, plus the touched tree's own tests (scraper: `cd scraper && npx vitest run <file>`; scripts: `node --test scripts/tests/<name>.test.mjs`). Run `npm run gate:local` before pushing. Docs/spec changes: `npm run docs:verify`; if you add an OD row, bump EXPECT.decisions in scripts/ops/build-plan-board.mjs and regenerate (`node scripts/ops/build-plan-board.mjs`, `node scripts/ops/render-board.mjs`).
4. Local DB: the environment builds ipodhan_test but services are not running at thread start. Run `service postgresql start` (and `service redis-server start` if needed) before integration tests. DATABASE_URL / REDIS_URL are set in the environment.
5. Get an independent review (a separate reviewer agent) of every non-trivial change before saying done; the author is never the only verifier. Re-run any check a sub-agent claims passed.
6. After a PR is created, watch it: fix CI failures caused by the change. Two failures are known and NOT caused by PRs: #1531 (test_memory_guard.py:316, cryptography "failed to map segment") and #1532 (deploy-script cases 22/22g). Comment once that a failure is the known one, citing the issue number.

## NEEDS THE OWNER'S GO-AHEAD (ask in the thread, ONE question at a time, with a recommended option and a one-line why)
- Merging any pull request into main or a release branch.
- Any deploy: staging manual dispatch beyond the scheduled windows, and every production deploy (prod only from a release/prod-<date> branch, deploy-linux.yml slot=prod).
- Any write to the staging or production database (repairs run dry-run first; --apply only on the owner's word).
- Destructive or irreversible actions: force-push, history rewrite, dropping tables/columns, deleting branches, disabling or skipping any test or gate. Never use --no-verify, [skip ci] or ALLOW_UNMERGED_DEPLOY unless the owner names it.
- Changing CI workflows, deploy scripts, security gates or .claude/rules.
Everything reversible and internal (code, tests, docs, branches, draft PRs, read-only checks against staging/prod) you decide yourself and report. Do not end a turn with an offer ("want me to...?"); do the next reversible step.

## ENVIRONMENTS (facts; measure, never assume)
- Production: https://ipodhan.com (as of 2026-12-08: release ea16ccca on branch release/prod-2026-12-07-next-patch, the GMP hotfix, OD-173). Staging: https://staging.ipodhan.com, serving main. Check with GET /api/version.
- Deploys run via GitHub Actions deploy-linux.yml (workflow_dispatch: slot, ref, mode, allow_unmerged) on a self-hosted runner; a merge to main deploys nothing. Staging windows 13:30 and 21:30 IST from VPS cron. Manual staging cap is 2 per day.
- The VPS and database are NOT reachable from a cloud thread (no SSH). Read staging/prod through their public pages and APIs, and through GitHub Actions workflows that run on the self-hosted runner (e.g. rating-repair.yml, prod-verify.yml).
- Proxy: for Node fetch use NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt. Only staging.ipodhan.com and ipodhan.com are allowed outside GitHub and package registries.
- Prove UI changes by driving the real site in Playwright (Chromium is preinstalled; launch with proxy: { server: process.env.https_proxy }), taking screenshots and reading them, not by reading code.

TIMEZONE: IST is the project timezone for every time a human reads (logs, briefs, schedules). Store UTC, show IST (.claude/rules/ist-timezone.md).

GMP (owner decision OD-172, SEBI advisory): Grey Market Premium is removed from every public page and API. Never reintroduce GMP display, scraping into public output, or GMP-derived ratings. The no_public_gmp audit (scripts/lib/no-public-gmp.mjs) must stay clean.

SIGNALS: Resolve every failure count to identities (which row/IPO/error). Call a failure "known" only with its issue number on the same line. A fix is closed only when it is on the production tag and its signal is gone.

REPORTING TO THE OWNER: plain words, lead with the result, IST times, real names and numbers. State unverified claims as unverified. Keep the owner's personal details out of commits, PRs, issues and any external service.

BOUNDARY: Never write to the 5Wealths workspace. Portfolio-level decisions (pricing, kill/promote, legal entity, traffic strategy) become a "TODO(5W):" note in the PR or reply for the owner to carry across.

STATUS BOARD: docs/design/board/ is generated (render-board.mjs) and published by the owner to the existing board link; do not create a second board artifact.

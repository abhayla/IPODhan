---
name: release-and-review-gates
description: Entry point for the release gate, independent review, owner status board and recurrence-gate rules. Use when cutting or proving a release, dispatching or answering a PR or release review, writing PR review lines, or updating the owner board.
---

# Release and review gates

These four rules stay in `.claude/rules/` because CI scripts and tests read or name them. They load by path; read the one you need directly:

- `.claude/rules/independent-review.md`: one Opus review per PR group (none for test-only or script-only PRs) and per release, tiers, PR-body lines, verdict log, waivers. Loads when you touch review scripts, review agents or `review-gate.yml`.
- `.claude/rules/staging-is-the-release-gate.md`: measured staging gate, pre-flight before a release branch, dependency order. Loads when you touch deploy workflows, `scripts/deploy/**` or `docs/ops/**`.
- `.claude/rules/owner-status-artifact.md`: the board is rendered from data, never hand-edited. Loads under `docs/design/board/**`.
- `.claude/rules/recurrence-detection-gate.md`: scraper write-path PRs change a detection check or declare `No detection change: <reason>`. Loads under scraper write paths.

The test site takes a release version only after its stage 1 passed, and is then held by itself. The release review GO
(run `--complete` with its record) or going live ends the hold. If you give a candidate up, close its `staging-hold`
issue (or deploy the head of main to staging). `.claude/rules/staging-deploy-cadence.md` R3.

## Order of a release: two stages (D289, requirement 14.3)

The test site is held only for what needs it. `release-brief.mjs` runs from a checkout of main; `--reviews`, `--known-red`,
`--tests-prod`, `--tests-candidate` and `--last-old-tests` are the same files in both stages.
`--state-current <file>` (both stages and `--complete`) is tracker document `state/current`, exported with `db_get` `as_file`
just before the run; red when its `prod_sha` is not what `/api/version` serves.
A test that failed only on the candidate in the single run may be proven to fail on both with `--repeat-runs <file>`
(at least 100 saved runs per version; format and every refusal in `scripts/ci/release-repeat-runs.mjs`).

1. Before taking the test site, also while another release holds it: make the browser lists (below) and run `live-value-check.py run
   --base <live sha> --head <C> --report <lv.json>`, then
   `node scripts/ci/release-brief.mjs --stage 1 --candidate <C> --ref <branch at C> --live-values <lv.json> ... --out <dir>`.
   It runs CI on the version and the pre-flight, reads reviews, size, secrets, rollback and migrations, and asks the test
   site for nothing. A release behind another is judged against what is live now, so run it once the release ahead is in
   the version's history and live, or expect the size check to count both.
2. Only after `STAGE 1 PASS`: take the test site. While it serves the live version (deploy live there first if it does
   not), save its values: `node scripts/audit-release-values.mjs --snapshot <before.json> --prod https://staging.ipodhan.com`.
   Then deploy, go back and forward, run the data job.
3. `node scripts/ci/release-brief.mjs --stage 2 --stage1 <dir>/stage1.json --values-before <before.json> --candidate <C> --ref <branch at C> ... --out <dir2>`.
   It fails unless the test site finished a data run on exactly this version (requirement 14.7): one that started
   after a deploy of this sha there finished, ran ok with the sources read, and ended before any other test-site
   deploy. It reads the deploy runs and `run-records-readings.yml` (slot=staging); a record it cannot read fails.
   A version put on the test site outside the 00:00, 08:00 and 14:00 IST slots has no such run by itself: once
   it is there, run `scraper-run-now.yml` (job=data, staging only), again if it ends red, and let that cycle
   finish before this stage.
   The value check fails when the deploy or the data run blanks a value (not proven wrong before) or turns one wrong.
   `TO JUDGE` lines (changed, no proven source) are for the release review. Differences from live are listed only.
   No snapshot, one of another version or an IPO missing from it is never a pass. If the data run finds a new IPO,
   the run reads it as missing: deploy live back, take the snapshot again, then forward.
   It refuses without a passed stage 1 of this version from the last 24 h, or when live moved away from this version.
   Its brief carries stage 1's results; the release review reads it.

4. Once live and after the first live data run, the same day (requirement 14.12):
   `node scripts/ci/release-brief.mjs --after-live <dir2>` (the stage 2 `--out` folder, with its `values/`). It runs
   `prod-verify.yml`; a failed page check says GO BACK and names the version. It writes `<dir2>/after-live.md`: five
   values this release changed on live pages, each with the document page or exchange stored for it. Values without
   one are listed as "source not recorded". The other same-day checks stay. It exits 3 when a value went blank on live
   (look now), and gives no values (TOO EARLY, exit 2) until a data run started after the deploy has finished.

A command without `--stage` runs everything in one go: only for a release already under way.

## The two browser-test lists (requirement 14.8)

`gh workflow run test.yml --ref main -f candidate=<C> -f live=<sha live serves>` runs the browser tests of both
versions on GitHub runners (no test site, no thread, about an hour). Then, in any thread:
`node scripts/ci/release-e2e-lists.mjs fetch --run <run id> --candidate <C> --live <sha live serves> --out <dir>` writes `<dir>/live.json` (`--tests-prod`) and
`<dir>/candidate.json` (`--tests-candidate`). A side whose job failed did not finish and is not a pass.

`-f tests_commit=<full sha on main>` gives BOTH versions the browser tests and sample data of that one commit (never app
code), for a test that was repaired on main after the version was cut. It is refused unless it is on main and holds
both versions. Both lists record it as `tests_from`; add `--tests-from <sha>` to `fetch` to require it.

## Running the check on GitHub (requirement 14.5)

The same stages run in `release-brief.yml`, which needs no thread once started. The repository is public, so no tracker
file goes there, and the run alone never says GO-READY.

1. `gh workflow run release-brief.yml --ref main -f candidate=<C> -f ref=<branch at C> -f stage=<empty|1|2>`.
   Checks that need the review records, the old red list, the test lists or the live-values report read INPUT MISSING.
2. Later, in any thread (the run prints its result into its job log, so no artifact download is needed):
   `node scripts/ci/release-brief.mjs --complete <run id> --values-before <before.json> --candidate <C> --ref <branch at C> --reviews ... --known-red ... --tests-prod ... --tests-candidate ... --last-old-tests ... --state-current ... [--live-values <lv.json>] [--stage1 <dir>/stage1.json] --out <dir>`.
   Only what the run could not judge is judged again; the rest stays as the run wrote it. It refuses when live or the
   test site moved, the run is another version's or a shadow's, or it is over 24 h old. A run not started with
   `--ref main` is read only from a checkout of its own commit. Stage 1 finished this way
   writes `stage1.json`; finishing a stage 2 run needs it (`--stage1`).

A candidate whose `ci.yml` run skipped Build or Lighthouse reads CI FAIL: run `ci.yml` on a version that has them run
after a red browser step.

## Plain-document PRs (owner 2026-12-26, row E-docs-only-checks)

A PR whose every changed file is a plain document merges on "Review lines" alone, which runs the secret scan, decision-number
uniqueness and document consistency itself. No AI review, body lines, waiting for other workflows or group merge. Open it
ready, not as a draft. The map is `scripts/ci/checks-by-file.mjs`: an added or edited ordinary `.md`, `.txt` or `.html` file
under `docs/`, outside `fixtures/`, `docs/design/probes/`, `docs/reviews/failure-classes/`, `docs/reviews/detection-checks/`
and `docs/design/ipo-type-population.md`. A deletion, a rename or one other file runs every check.

## PR Gate by area (row E-checks-by-area)

The `changes` job of `pr-gate.yml` runs main's copy of the same map (`AREAS`) and skips what the changed files cannot
break: website files only skips the scraper suite, scraper integration, Python and deploy tests; scraper files only
skips website lint, type-check, unit tests, build and deploy tests. Unit tests that read the other tree or `docs/`
still run. Shared code, database, settings, workflows, scripts and release groups (`Group members:`) run everything.
A file the map does not claim runs everything and fails that job until it is added to the map.


## Live values before review (row E-live-values-before-review, D179)

A PR touching the read or save path (`scraper/src`, reader scripts, `persist-filing.ts`, `packages/shared/src`) carries `Live values: PASS @ <head>`; `review-mechanical.mjs dispatch` refuses without it. Run on this
machine, with a local PostgreSQL and `scraper/scripts/requirements.txt` plus the OCR packages installed:

1. `python3 scripts/ci/live-value-check.py snapshot --out <dir> --dispatch` (read-only Actions reads of production).
   It first reuses the shared reading in `/mnt/project-files/live-value-check/shared/` when it is complete, under 24 h old,
   of the live version the site serves now, of today's current IPOs and with their stored values unchanged; otherwise it takes a new one and shares it
   (`--fresh` forces a new one). Only an unfinished run in the live deploy queue refuses a new read, never CI or a
   test-site deploy. `run` refuses a reading of another live version, a too old one or an incomplete one.
2. `python3 scripts/ci/live-value-check.py run --snapshot <dir> --read-documents --head <head> --report <file>` and paste its last lines.

A document that cannot be downloaded from this machine is taken from the server's stored copy by the read-only
`document-copies-read.yml` (checked against its sha256); do not waive an IPO for a failed download.

Two things run: the filing save step, and the field-plan walk with only its document fetcher (on the copied live values,
then again after the save step). NSE, BSE and Chittorgarh answers, admin holds,
source overrides, gap keys, witness verdicts, the scheduler and the fetch are not exercised. Stored
receipts are seeded from the provenance log; if that log cuts them and the change touches the walk, the IPO is not judged.

What blocks: a value readers see that changes or goes blank, a child row the public page or API shows that changes or goes,
and anything the script could not read ("not checked", which includes a field added to a row readers already see, and a
row with no name to look for). What does not block, and is listed for the reviewer: a blank that becomes filled, a new date,
ISIN or symbol that every stored NSE/BSE answer matches, and a child row readers do not see.

**Files neither step runs** (night jobs, identity jobs, the scheduler) do not change the verdict and need no waiver. The run
prints `Live values tester must run @ <head>: <file>` for each. The separate tester runs it and the PR body carries
`Tester ran @ <head>: <file> :: <what was run and what it showed>`; the required "Review lines" check fails without it.

**A later commit:** `python3 scripts/ci/live-value-check.py carry --report <file from --report> --head <new head>` prints the
lines for the new head when nothing the run can execute has changed (tests, docs, web pages, unimported jobs), and refuses
otherwise. Add `--body-file <PR body>` to restamp waiver lines. The script decides; never restamp a line by hand. An older
tester line is void after any later change to code under `scraper/`, `scripts/` or `packages/` (tests and docs excepted).
A deleted or renamed code file needs its tester line too. So always run with `--report`.

**Time:** reader outputs are kept in `/mnt/project-files/live-read-cache/`, so a document is read again only when the reader,
its switches, its packages or the file changes.

Fix a `FAIL` in the PR. A value that is right to change, or cannot be judged, needs the coordinator. The PR body then carries,
all for the current head: the script's `Live values run:` line; `Live values: WAIVED @ <head> - <N> values, <reason>
coordinator (owner) <HH:MM> IST` on one line; and one line per value,
`Live value waived @ <head>: <value as printed> :: <evidence> coordinator (owner) <HH:MM> IST`; and, for every slug the run line
lists after `IPOs not judged:`, one line `Live IPO not judged @ <head>: <slug> :: <reason> coordinator (owner) <HH:MM> IST`.
`--slugs` or `--base` give a try-out only, which cannot be waived.

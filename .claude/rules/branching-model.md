---
paths:
  - ".github/workflows/**"
  - "scripts/deploy*"
  - "scripts/deploy/**"
  - "docs/ops/**"
  - ".claude/hooks/**"
---

# Branching model — one frozen production line, main never frozen

version: "1.1.0" (owner decision 2026-09-05; D163 2026-12-26; SSOT of the model = `docs/ops/branching-model.md`)

- MUST deploy production ONLY from a `release/prod-<date>` branch:
  `gh workflow run deploy-linux.yml --ref release/prod-<date> -f slot=prod -f ref=<sha> -f final_review=<release row>@<sha12>` (the S2 pointer) where `<sha>` is
  reachable from that branch. The workflow and the `deploy-branch-guard` hook refuse anything else (W-141).
- MUST cut `release/prod-<date>` from `main` only at a sha that staging serves, with one completed staging data run and
  one full test run (all areas) on that exact sha, both green; the release brief starts both and checks them. A skipped
  run does not count. MUST tag `prod-<date>` after the served sha is verified.
- MUST start a release when reviewed fixes are merged and no release is running: there are no train times (D163).
- MUST keep `main` open: work branches (`fix/*`, `chore/*`, `feat/*`, worktrees via `wt-new.ps1`) PR into `main`;
  staging deploys itself after 20 quiet minutes, never on push and never during a release proof or a data run
  (`staging-deploy-cadence.md`). Merge to `main` only after the last staging read a pending brief depends on.
- MUST route an outage-class fix for the current production line as `hotfix/*` from the release branch,
  PR into that release branch, deploy from it, then cherry-pick to `main` (never merge main into a release).
- MUST NOT ask the owner which branch to use; the table in `docs/ops/branching-model.md` decides.
- MUST delete a `release/prod-*` branch only after the NEXT release is verified in production (keep one back).

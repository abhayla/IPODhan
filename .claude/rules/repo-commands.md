---
name: repo-commands
description: >
  Lists the production-verification and repo-level script and gate commands (audit:*, docs:verify, detection registry, scripts self-tests).
paths: ["scripts/**", ".github/**", "docs/**", "package.json", "web/package.json", "scraper/package.json"]
version: "1.0.0"
---

# Production verification and repo-level commands

<!-- Moved verbatim from CLAUDE.md (E-claude-md-size, 16 Dec 2026) so it loads on demand instead of on every turn. -->

```bash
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


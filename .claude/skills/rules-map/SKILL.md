---
name: rules-map
description: Checklist of where every former always-loaded rule lives after the 18 Dec 2026 context cut (skill, path-scoped rule or global digest). Use when a rule file you remember is missing or you need to find a rule's full text.
---

# Rules map (18 Dec 2026, PROC row, M-PROC)

Before: CLAUDE.md plus 16 rule files without frontmatter were loaded at every session start (about 115.8 KB). After: CLAUDE.md plus 5 short global rules. Old path -> new home; the full text of each moved rule is unchanged except a frontmatter header.

| Old rule (`.claude/rules/`) | New home | Load |
|---|---|---|
| claude-behavior.md | skills/claude-behavior/SKILL.md; digest in core-behavior.md | on demand |
| decision-authority.md | skills/decision-authority/SKILL.md; digest in core-behavior.md | on demand |
| supervisor-verification.md | skills/supervisor-verification/SKILL.md; digest in core-behavior.md | on demand |
| engineering-roles.md | skills/engineering-roles/SKILL.md; digest in core-behavior.md | on demand |
| git-collaboration.md | skills/git-collaboration/SKILL.md; digest in git-and-pr-gates.md | on demand |
| defect-fix-contract.md | skills/defect-fix-contract/SKILL.md; digest in data-fix-discipline.md | on demand |
| signal-ownership.md | skills/signal-ownership/SKILL.md; digest in data-fix-discipline.md | on demand |
| spec-verified-recommendations.md | skills/spec-verified-recommendations/SKILL.md; digest in data-fix-discipline.md | on demand |
| prompt-auto-enhance-rule.md | skills/prompt-enhance-pipeline/SKILL.md (banner mandate no longer loaded every turn) | on demand |
| independent-review.md | stays (tests and CI scripts read it); now has `paths:` | review files |
| staging-is-the-release-gate.md | stays (CLAUDE.md and docs cite it); now has `paths:` | deploy files |
| owner-status-artifact.md | stays; frontmatter fixed (the old `# Scope: paths` header was not YAML, so it loaded always) | board files |
| recurrence-detection-gate.md | stays; same frontmatter fix | scraper write paths |
| ist-timezone.md | stays; now has `paths:`; digest in data-fix-discipline.md | web, scraper, shared, scripts |
| security-baseline.md | stays; now has `paths:`; never-items in safety-never-items.md | code and workflow paths |
| root-cause-first.md | stays global, unchanged | always |
| (new) core-behavior, git-and-pr-gates, data-fix-discipline, safety-never-items | global digests | always |
| (new) release-and-review-gates skill | entry point to the four release/review rules | on demand |

The other 82 rule files already carried `paths:` frontmatter and are unchanged.

Not moved into a skill: independent-review.md (its tier list is compared with `scripts/ci/review-tiers.mjs` by `scripts/ci/tests/require-review-lines.test.mjs`, so moving it needs a script change). Comment-only mentions of the old paths remain in scripts and `.claude/hooks/session-governance-status.sh`.

## Follow-up: path scoping (18 Dec 2026, E-proc-rules-cut-fu2)

Only the 5 global rules (core-behavior, git-and-pr-gates, data-fix-discipline, safety-never-items, root-cause-first) have no `paths:`; every other rule is path-scoped. This follow-up narrowed 13 globs so a first file read loads fewer rules. Measured with the glob matcher (bytes of rule files loaded on a first read): `web/app/page.tsx` 114,351 -> 84,305; `scraper/src/index.ts` 119,242 -> 88,765.

| Rule | Now loads on |
|---|---|
| vue, vue-e2e, bun-elysia, hono-conventions, firebase, prisma-conventions (wrong stack for this repo) | only files of their own stack (`*.vue`, `bunfig.toml`, `*.hono.ts`, `firebase.json`, `*.prisma` ...), so never here |
| web-deploy-readiness | `firebase.json`, nginx configs, `sites-available` (no longer every `*.tsx`) |
| dod-verbs, goal-anchored-decisions, plan-before-coding | `docs/design/**`, `docs/reviews/**` (plus agents and skills for dod-verbs, `docs/plans/**` for plan-before-coding); the short digest is in core-behavior |
| human-approval-gates | workflows, deploy scripts, `scripts/ops/**` |
| independent-test-verification | e2e tests and test agents |
| workflow | `.claude/skills/**`, `.claude/agents/**` |

## Relevance pass (18 Dec 2026, E-proc-rules-relevance)

Rules now load only on the files they govern (docs: path-scoped rules load when Claude reads, writes or edits a matching file; rules without `paths` load at launch).

| Change | Where the text is now |
|---|---|
| testing.md (23.9 KB) cut to a 3.3 KB rule | rest verbatim in skill `testing-reference` (`SKILL.md` and `structured-test-output.md`) |
| Dead-stack rules (android*, flutter, firebase, fastapi*, prisma, vue*, hono, bun-elysia, self-hosted-windows-vps-deploy, web-deploy-readiness) | moved unchanged to `docs/archived-rules/`; copy one back to `.claude/rules/` with a `paths:` list to use it |
| error-handling, design-principles, code-readability, security-baseline, ist-timezone-mechanics, cache-key-and-ttl-ssot, redis-best-effort-fail-open, schema-imports, output-plausibility-verification, utc-naive-timestamp-normalization | same file, `paths:` narrowed to server code (`web/lib`, `web/app/api`, `scraper/src`, `packages/shared/src`, plus `scripts` or workflows where the rule names them), no longer pages or components |
| drizzle-migration-gated-ddl, pm2-scheduled-one-shot-scraper, shared-package-build, spec-adherence | `paths:` narrowed (no blanket `.github/workflows/*.yml`) |

Guard: `python3 scripts/context/rule-audit.py --check` (lean-context-gate.yml, base-branch copy) fails a rule with no `paths:` that is not in `scripts/context/rule-globals.txt`, a changed rule with a dead or over-broad glob, or a changed rule over 4 KB (or over its entry in `scripts/context/rule-size-baseline.json`, which can only shrink).

## Server rule split (18 Dec 2026, E-proc-server-rules-split)

Each rule below is now a short must-do rule (Top-Level MUST NOTs and CRITICAL RULES, under 4 KB) in the same `.claude/rules/` file; the full original text, verbatim, is in the skill named in the row, which loads on demand.

| Rule (short rule stays) | Full text now in skill |
|---|---|
| error-handling | error-handling-reference |
| security-baseline | security-baseline-reference |
| spec-adherence | spec-adherence-reference |
| design-principles | design-principles-reference |
| architecture-patterns (must-dos rewritten from its sections and CLAUDE.md) | architecture-patterns-reference |
| code-readability | code-readability-reference |
| ist-timezone | ist-timezone-reference |
| non-fatal-side-effects | non-fatal-side-effects-reference |
| notifier-integration | notifier-integration-reference |
| owner-gated-feature-flags | owner-gated-feature-flags-reference |
| cache-key-and-ttl-ssot | cache-key-and-ttl-ssot-reference |
| redis-best-effort-fail-open | redis-best-effort-fail-open-reference |

Measured first-read bytes (glob matcher, `rule-audit.py --sample`): scraper source `scraper/src/index.ts` 88,975 -> 48,863; web API route `web/app/api/calendar/route.ts` 68,001 -> 44,616. No-loss: `noloss-check.py 9f8858c HEAD --also .claude/skills` found 797 of 798 old lines; the 1 missing is the rewritten architecture-patterns frontmatter description. Not split (no CRITICAL RULES section to keep): ist-timezone-mechanics.

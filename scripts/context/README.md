# scripts/context: cut what Claude Code loads at session start

Repo-agnostic helpers (Python 3, run from the repo root, need `git`). Nothing here names a project.

| Script | Use |
|---|---|
| `rule-audit.py` | Lists rules that load at every session start (no YAML `paths:`, or a non-YAML header), globs that match no tracked file (wrong stack), and globs that match most of the repo. `--sample FILE` prints which rules and how many bytes load on a first read of that file: run it before and after a change. |
| `rule-audit.py --check` | CI gate (`lean-context-gate.yml`, which runs the base-branch copy; self-test only in pr-gate and docs-gate): scans `.claude/rules/**` recursively and nested monorepo dirs. Fails on a rule with no `paths:` outside `rule-globals.txt`, any dead glob (every rule, every PR), a changed rule that is too broad or over `--cap` (4096 B) or its `rule-size-baseline.json` entry, globals over cap, CLAUDE.md/AGENTS.md over 200 lines, SKILL.md over 500 lines or description over 1536 chars, skill descriptions growing past budget. The allowlist and baseline are read from the merge-base; raising them needs a `Lean-gate change:` line in the PR body. `test_rule_audit.py` is its self-test. |
| `noloss-check.py OLD NEW` | Proves a refactor lost no rule text: every old line must still exist in the new file or under `--also` (e.g. `.claude/skills`). Frontmatter and scope-header lines appear as missing; explain them. Exits 1 when lines are missing beyond `--allow-missing N`. |

Method: (1) `rule-audit.py --sample <a file per area>` to get the baseline; (2) give each rule narrow `paths:` (only the files where it bites), move rarely needed long rules into skills, keep a few short global digests; (3) re-run the audit and record before/after bytes in the PR; (4) run `noloss-check.py <base> HEAD --also .claude/skills`.

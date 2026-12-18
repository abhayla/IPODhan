# scripts/context: cut what Claude Code loads at session start

Repo-agnostic helpers (Python 3, run from the repo root, need `git`). Nothing here names a project.

| Script | Use |
|---|---|
| `rule-audit.py` | Lists rules that load at every session start (no YAML `paths:`, or a non-YAML header), globs that match no tracked file (wrong stack), and globs that match most of the repo. `--sample FILE` prints which rules and how many bytes load on a first read of that file: run it before and after a change. |
| `rule-audit.py --check` | CI gate (pr-gate, docs-gate): fails on a rule with no `paths:` outside `rule-globals.txt`, a changed rule with a dead or too-broad glob, or a changed rule over `--cap` (4096 B) or its `rule-size-baseline.json` entry. `test_rule_audit.py` is its self-test. |
| `noloss-check.py OLD NEW` | Proves a refactor lost no rule text: every old line must still exist in the new file or under `--also` (e.g. `.claude/skills`). Frontmatter and scope-header lines appear as missing; explain them. Aim: 0 unexplained. |

Method: (1) `rule-audit.py --sample <a file per area>` to get the baseline; (2) give each rule narrow `paths:` (only the files where it bites), move rarely needed long rules into skills, keep a few short global digests; (3) re-run the audit and record before/after bytes in the PR; (4) run `noloss-check.py <base> HEAD --also .claude/skills`.

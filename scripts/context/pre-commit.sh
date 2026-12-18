#!/bin/sh
# Local backstop for repos with no CI (copy to .git/hooks/pre-commit, or wire into husky/pre-commit).
# Advisory: a contributor can skip it with --no-verify. Compares the working tree with the default branch,
# or with the empty tree when the repo has no remote (then every rule is checked as new).
base=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || { git rev-parse --verify -q origin/main || git rev-parse --verify -q main; } 2>/dev/null)
[ -n "$base" ] || base=4b825dc642cb6eb9a060e54bf8d69288fbee4904
exec python3 scripts/context/rule-audit.py --check --base "$base"

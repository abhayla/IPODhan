#!/usr/bin/env python3
"""Line-level no-loss check for a rules/context refactor. Repo-agnostic.

Every non-empty line of each file under --prefix that changed between OLD and NEW must still
appear (whitespace-normalised) in its renamed/modified counterpart or in any file under --also
in NEW (use it when text moves from rules into skills). Lines that are only frontmatter or
scope headers show up as "missing": explain them with --allow-missing N (the count you explained).
Exits 1 when more lines are missing than allowed, or when a ref is not found.

Default scope: every `.claude/rules/**` (also nested monorepo folders), CLAUDE.md, CLAUDE.local.md and AGENTS.md at any depth.
--prefix replaces that default with explicit path prefixes.

Usage: python3 scripts/context/noloss-check.py OLD_REF NEW_REF [--prefix .claude/rules --prefix CLAUDE.md] [--also .claude/skills]
"""
import argparse, re, subprocess, sys

DEFAULT_SCOPE = re.compile(r"(^|.*/)(\.claude/rules/.+|(CLAUDE|CLAUDE\.local|AGENTS)\.md)$")


def sh(*a):
    r = subprocess.run(a, capture_output=True)
    if r.returncode: raise SystemExit(f"FAIL {' '.join(a)}: {r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout.decode("utf-8", "replace")


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("old"); ap.add_argument("new")
    ap.add_argument("--prefix", action="append")
    ap.add_argument("--also", action="append", default=[])
    ap.add_argument("--allow-missing", type=int, default=0)
    a = ap.parse_args()
    for ref in (a.old, a.new): sh("git", "rev-parse", "--verify", ref + "^{commit}")
    pairs = []
    t = sh("git", "diff", "--name-status", "-z", "-M", a.old, a.new).split("\0")
    i = 0
    while i < len(t) and t[i]:
        st = t[i]
        if st.startswith("R"): pairs.append((t[i + 1], t[i + 2])); i += 3
        else:
            if st == "M": pairs.append((t[i + 1], t[i + 1]))
            elif st == "D": pairs.append((t[i + 1], None))
            i += 2
    extra = set()
    for d in a.also:
        for f in sh("git", "ls-tree", "-r", "--name-only", "-z", a.new, d).split("\0"):
            if f: extra |= {norm(x) for x in sh("git", "show", f"{a.new}:{f}").splitlines()}
    tot = found = 0
    missing = []
    for o, n in pairs:
        in_scope = any(o == p or o.startswith(p.rstrip("/") + "/") for p in a.prefix) if a.prefix else bool(DEFAULT_SCOPE.match(o))
        if not in_scope: continue
        pool = ({norm(x) for x in sh("git", "show", f"{a.new}:{n}").splitlines()} if n else set()) | extra
        for line in sh("git", "show", f"{a.old}:{o}").splitlines():
            t = norm(line)
            if not t: continue
            tot += 1
            if t in pool: found += 1
            else: missing.append((o, n, t))
    print(f"{len(pairs)} changed files; old lines {tot} found {found} missing {len(missing)}")
    for m in missing: print(m)
    if len(missing) > a.allow_missing:
        print(f"FAIL {len(missing)} missing lines, {a.allow_missing} allowed"); return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

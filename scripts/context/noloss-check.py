#!/usr/bin/env python3
"""Line-level no-loss check for a rules/context refactor. Repo-agnostic.

Every non-empty line of each file under --prefix that changed between OLD and NEW must still
appear (whitespace-normalised) in its renamed/modified counterpart or in any file under --also
in NEW (use it when text moves from rules into skills). Lines that are only frontmatter or
scope headers show up as "missing": explain them, the aim is 0 UNEXPLAINED lines.

Usage: python3 scripts/context/noloss-check.py OLD_REF NEW_REF [--prefix .claude/rules --prefix CLAUDE.md] [--also .claude/skills]
"""
import argparse, re, subprocess, sys


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("old"); ap.add_argument("new")
    ap.add_argument("--prefix", action="append", default=[".claude/rules", "CLAUDE.md"])
    ap.add_argument("--also", action="append", default=[])
    a = ap.parse_args()
    pairs = []
    for l in sh("git", "diff", "--name-status", "-M", a.old, a.new).splitlines():
        p = l.split("\t")
        if p[0].startswith("R"): pairs.append((p[1], p[2]))
        elif p[0] == "M": pairs.append((p[1], p[1]))
        elif p[0] == "D": pairs.append((p[1], None))
    extra = ""
    for d in a.also:
        for f in sh("git", "ls-tree", "-r", "--name-only", a.new, d).split():
            extra += " " + norm(sh("git", "show", f"{a.new}:{f}"))
    tot = found = 0
    missing = []
    for o, n in pairs:
        if not any(o == p or o.startswith(p.rstrip("/") + "/") for p in a.prefix): continue
        pool = (norm(sh("git", "show", f"{a.new}:{n}")) if n else "") + extra
        for line in sh("git", "show", f"{a.old}:{o}").splitlines():
            t = norm(line)
            if not t: continue
            tot += 1
            if t in pool: found += 1
            else: missing.append((o, n, t))
    print(f"{len(pairs)} changed files; old lines {tot} found {found} missing {len(missing)}")
    for m in missing: print(m)
    return 0


if __name__ == "__main__":
    sys.exit(main())

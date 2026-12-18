#!/usr/bin/env python3
"""Audit Claude Code rule files (.claude/rules/*.md) for context cost. Repo-agnostic.

Reports, from the repo root:
  - rules with no YAML `paths:` (they load at every session start)
  - rules whose frontmatter is not YAML (e.g. a `# Scope:` comment header, so they load always)
  - globs that match zero tracked files (wrong stack or dead path: the rule never loads)
  - broad globs that match more than --broad percent of tracked files
  - with --sample FILE ...: which rules load on a first read of that file, and their total bytes

Usage: python3 scripts/context/rule-audit.py [--rules-dir .claude/rules] [--broad 40] [--sample web/app/page.tsx ...]
"""
import argparse, glob, os, re, subprocess, sys


def glob_re(g):
    r, i = "", 0
    while i < len(g):
        if g.startswith("**/", i): r += "(?:.*/)?"; i += 3
        elif g.startswith("**", i): r += ".*"; i += 2
        elif g[i] == "*": r += "[^/]*"; i += 1
        elif g[i] == "?": r += "[^/]"; i += 1
        elif g[i] == "{":
            j = g.index("}", i)
            r += "(?:" + "|".join(re.escape(x) for x in g[i + 1:j].split(",")) + ")"; i = j + 1
        else: r += re.escape(g[i]); i += 1
    return re.compile("^" + r + "$")


def read_rule(path):
    """Return (status, globs). status: 'ok' | 'no-frontmatter' | 'no-paths'."""
    t = open(path, encoding="utf-8").read()
    m = re.match(r"---\n(.*?)\n---", t, re.S)
    if not m: return "no-frontmatter", []
    m2 = re.search(r"^paths:\s*(.*?)(?=^\S|\Z)", m.group(1), re.S | re.M)
    if not m2: return "no-paths", []
    body = m2.group(1)
    items = re.findall(r"""["']([^"']+)["']""", body) or [x.strip() for x in re.findall(r"^\s*-\s*(\S+)", body, re.M)]
    return "ok", items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rules-dir", default=".claude/rules")
    ap.add_argument("--broad", type=float, default=40.0)
    ap.add_argument("--sample", nargs="*", default=[])
    a = ap.parse_args()
    files = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout.split("\n")
    files = [f for f in files if f]
    rules = {os.path.basename(p): read_rule(p) for p in sorted(glob.glob(os.path.join(a.rules_dir, "*.md")))}
    sizes = {n: os.path.getsize(os.path.join(a.rules_dir, n)) for n in rules}
    always = [n for n, (s, _) in rules.items() if s != "ok"]
    print(f"{len(rules)} rules, {len(always)} load at session start ({sum(sizes[n] for n in always)} bytes):")
    for n in always: print(f"  ALWAYS  {n}  {sizes[n]}B  ({rules[n][0]})")
    for n, (s, globs) in rules.items():
        for g in globs:
            hits = sum(1 for f in files if glob_re(g).match(f))
            if hits == 0: print(f"  DEAD    {n}: {g} matches no tracked file (wrong stack or stale path)")
            elif 100.0 * hits / len(files) > a.broad: print(f"  BROAD   {n}: {g} matches {hits}/{len(files)} files")
    for s in a.sample:
        loaded = [n for n, (st, g) in rules.items() if st != "ok" or any(glob_re(x).match(s) for x in g)]
        print(f"first read of {s}: {len(loaded)} rules, {sum(sizes[n] for n in loaded)} bytes")
        for n in loaded: print(f"    {n} {sizes[n]}")


if __name__ == "__main__":
    sys.exit(main())

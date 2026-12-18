#!/usr/bin/env python3
"""Audit Claude Code rule files (.claude/rules/*.md) for context cost. Repo-agnostic.

Report mode (default), run from the repo root:
  - rules with no YAML `paths:` (they load at every session start) and rules whose
    frontmatter is not YAML (e.g. a `# Scope:` comment header, so they also load always)
  - globs that match zero tracked files (wrong stack or dead path: the rule never loads)
  - broad globs that match more than --broad percent of tracked files
  - --sample FILE ...: which rules load on a first read of that file, and their bytes

Gate mode (--check): exits 1 when
  1. a rule outside the global allowlist has no YAML `paths:` (it would load every session)
  2. a non-allowlisted rule starts with a non-YAML scope header
  3. a CHANGED rule (git diff vs --base) has a glob that matches no tracked file
  4. a CHANGED rule has a glob matching more than --broad percent of tracked files
  5. a CHANGED rule is larger than max(--cap, its size in the baseline file)
  6. the allowlist names a rule that does not exist

Glob semantics follow https://code.claude.com/docs/en/memory (path-specific rules):
`*.md` matches anywhere, `/*.md` only the base directory, `**` crosses folders.

Usage: rule-audit.py [--rules-dir D] [--broad 40] [--sample F ...]
       rule-audit.py --check [--base origin/main] [--cap 4096]
                     [--allow FILE] [--baseline FILE] [--write-baseline]
"""
import argparse, glob, json, os, re, subprocess, sys


def glob_re(g):
    anchored = g.startswith("/")
    g = g.lstrip("/")
    if not anchored and "/" not in g:
        g = "**/" + g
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


def tracked():
    out = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout
    return [f for f in out.split("\n") if f]


def changed_rules(base, rules_dir):
    r = subprocess.run(["git", "diff", "--name-only", f"{base}...HEAD", "--", rules_dir], capture_output=True, text=True)
    if r.returncode != 0:
        r = subprocess.run(["git", "diff", "--name-only", base, "--", rules_dir], capture_output=True, text=True, check=True)
    return {os.path.basename(p) for p in r.stdout.split("\n") if p.endswith(".md")}


def hits_of(g, files):
    rx = glob_re(g)
    return sum(1 for f in files if rx.match(f))


def check(a, rules, sizes, files):
    allow = {l.strip() for l in open(a.allow) if l.strip() and not l.startswith("#")} if os.path.exists(a.allow) else set()
    base_sizes = json.load(open(a.baseline)) if os.path.exists(a.baseline) else {}
    changed = changed_rules(a.base, a.rules_dir)
    bad = []
    for n in sorted(allow - set(rules)): bad.append(f"{n}: named in the global allowlist but missing")
    for n, (st, globs) in sorted(rules.items()):
        if n in allow: continue
        if st != "ok":
            head = open(os.path.join(a.rules_dir, n), encoding="utf-8").read(400)
            why = "non-YAML scope header" if re.search(r"^#\s*Scope:", head, re.M) else "no YAML `paths:`"
            bad.append(f"{n}: {why}; it would load every session. Add `paths:` or, if it must be global, add it to {a.allow}")
    for n in sorted(changed & set(rules)):
        if n in allow: continue
        st, globs = rules[n]
        for g in globs:
            h = hits_of(g, files)
            if h == 0: bad.append(f"{n}: glob {g!r} matches no tracked file")
            elif 100.0 * h / len(files) > a.broad: bad.append(f"{n}: glob {g!r} matches {h}/{len(files)} files (over {a.broad:g}%)")
        limit = max(a.cap, base_sizes.get(n, 0))
        if sizes[n] > limit: bad.append(f"{n}: {sizes[n]} B is over its limit {limit} B (cap {a.cap}); split it into a short rule plus a skill")
    for line in bad: print("FAIL  " + line)
    print(f"rule-audit --check: {len(bad)} problem(s), {len(changed)} changed rule(s), {len(rules)} rules")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rules-dir", default=".claude/rules")
    ap.add_argument("--broad", type=float, default=40.0)
    ap.add_argument("--sample", nargs="*", default=[])
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--cap", type=int, default=4096)
    ap.add_argument("--allow", default="scripts/context/rule-globals.txt")
    ap.add_argument("--baseline", default="scripts/context/rule-size-baseline.json")
    ap.add_argument("--write-baseline", action="store_true")
    a = ap.parse_args()
    files = tracked()
    rules = {os.path.basename(p): read_rule(p) for p in sorted(glob.glob(os.path.join(a.rules_dir, "*.md")))}
    sizes = {n: os.path.getsize(os.path.join(a.rules_dir, n)) for n in rules}
    if a.write_baseline:
        json.dump({n: s for n, s in sorted(sizes.items()) if s > a.cap}, open(a.baseline, "w"), indent=1)
        print(f"wrote {a.baseline}"); return 0
    if a.check: return check(a, rules, sizes, files)
    always = [n for n, (s, _) in rules.items() if s != "ok"]
    print(f"{len(rules)} rules, {len(always)} load at session start ({sum(sizes[n] for n in always)} bytes):")
    for n in always: print(f"  ALWAYS  {n}  {sizes[n]}B  ({rules[n][0]})")
    for n, (s, globs) in rules.items():
        for g in globs:
            h = hits_of(g, files)
            if h == 0: print(f"  DEAD    {n}: {g} matches no tracked file (wrong stack or stale path)")
            elif 100.0 * h / len(files) > a.broad: print(f"  BROAD   {n}: {g} matches {h}/{len(files)} files")
    for s in a.sample:
        loaded = [n for n, (st, g) in rules.items() if st != "ok" or any(glob_re(x).match(s) for x in g)]
        print(f"first read of {s}: {len(loaded)} rules, {sum(sizes[n] for n in loaded)} bytes")
        for n in loaded: print(f"    {n} {sizes[n]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

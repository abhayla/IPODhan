#!/usr/bin/env python3
"""Audit Claude Code context files (rules, CLAUDE.md, AGENTS.md, SKILL.md) for load cost. Repo-agnostic.

Report mode (default, run from the repo root): rules that load every session, dead and broad globs,
skill description totals, and `--sample FILE ...` (rules and bytes loaded on a first read of FILE).

Gate mode (--check) exits 1 with a reason per problem:
  1. rules: every tracked `**/.claude/rules/**/*.md` (recursive, nested monorepo dirs; globs are matched
     relative to the folder that holds that `.claude`). A rule outside the allowlist needs YAML `paths:`
     (tab-indented YAML (a hard YAML error) or an empty `paths:` loads like no paths, so it counts as global).
  2. every rule, every run: no dead glob (matches no tracked file under its base folder).
  3. changed rules: no glob over --broad percent of files; size <= max(--cap, baseline entry).
  4. allowlisted globals: each <= --cap and all together <= --global-cap.
  5. CLAUDE.md, CLAUDE.local.md, AGENTS.md <= 200 lines (with @imports, 4 hops); SKILL.md <= 500 lines;
     a skill description <= 1536 chars. Files already over a limit may only shrink.
  6. skill descriptions in total stay within max(--skill-budget, total at base).
  7. gate integrity: the allowlist and the baseline are read from the BASE commit (merge-base). A PR that
     adds an allowlist entry or raises/adds a baseline value fails unless --allow-gate-change REASON is given
     (or env LEAN_GATE_CHANGE; CI passes it from a `Lean-gate change:` line in the PR body, a visible review line).
  CI should run the BASE branch copy of this script against the PR tree.

Glob semantics follow https://code.claude.com/docs/en/memory: `*.md` matches anywhere, `/*.md` only the
base folder, `**` crosses folders, `{a,b}` expands, `[..]` is a class, `paths` may be a YAML list or a
comma-separated string.
"""
import argparse, fnmatch, json, os, re, subprocess, sys

CAP_CLAUDE, CAP_SKILL, CAP_DESC, IMPORT_HOPS = 200, 500, 1536, 4
RULE_RX = re.compile(r"(^|.*/)\.claude/rules/(.+\.md)$")


def expand(g):
    m = re.search(r"\{([^{}]*)\}", g)
    if not m: return [g]
    return [x for alt in m.group(1).split(",") for x in expand(g[:m.start()] + alt + g[m.end():])]


def glob_re(g):
    anchored = g.startswith("/")
    g = g.lstrip("/")
    if not anchored and "/" not in g: g = "**/" + g
    r, i = "", 0
    while i < len(g):
        if g.startswith("**/", i): r += "(?:.*/)?"; i += 3
        elif g.startswith("**", i): r += ".*"; i += 2
        elif g[i] == "*": r += "[^/]*"; i += 1
        elif g[i] == "?": r += "[^/]"; i += 1
        elif g[i] == "[" and "]" in g[i + 1:]:
            j = g.index("]", i + 1); cls = g[i + 1:j]
            r += "[" + ("^" + cls[1:] if cls[:1] in "!^" and cls else cls).replace("\\", "\\\\") + "]"; i = j + 1
        else: r += re.escape(g[i]); i += 1
    return re.compile("^" + r + "$")


def matcher(g):
    rxs = [glob_re(x) for x in expand(g)]
    return lambda f: any(r.match(f) for r in rxs)


def sh(*a, cwd=None):
    r = subprocess.run(a, capture_output=True, cwd=cwd)
    if r.returncode: raise RuntimeError(f"{' '.join(a)}: {r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout.decode("utf-8", "replace")


def tracked():
    return [f for f in sh("git", "ls-files", "-z").split("\0") if f]


def read(path):
    return open(path, encoding="utf-8-sig", errors="replace").read().replace("\r\n", "\n")


def parse_rule(text):
    """(status, globs). status 'ok' = scoped; 'no-frontmatter' | 'no-paths' | 'empty-paths' load every session."""
    m = re.match(r"---\n(.*?)\n---", text, re.S)
    if not m or re.search(r"^[ ]*\t", m.group(1), re.M): return "no-frontmatter", []
    m2 = re.search(r"^paths:[ \t]*(.*?)(?=^[^\s-]|\Z)", m.group(1), re.S | re.M)
    if not m2: return "no-paths", []
    body = m2.group(1).strip()
    if body.startswith("[") and body.endswith("]"): body = body[1:-1]
    items = [x.strip().strip("'\"") for x in re.findall(r"^\s*-\s*(.+)$", body, re.M)]
    if not items: items = [x.strip().strip("'\"") for x in re.split(r",(?![^{]*})", body) if x.strip()]
    items = [x for x in items if x]
    return ("ok", items) if items else ("empty-paths", [])


def find_rules(files):
    """key -> (path, base_dir). key is the path under the repo's top `.claude/rules/` when top-level, else the full path."""
    out = {}
    for f in files:
        m = RULE_RX.match(f)
        if m: out[m.group(2) if m.group(1) == "" else f] = (f, m.group(1))
    return out


def desc_of(text):
    m = re.match(r"---\n(.*?)\n---", text, re.S)
    if m and re.search(r"^disable-model-invocation:\s*true", m.group(1), re.M): return ""
    m2 = m and re.search(r"^description:[ \t]*(.*?)(?=^\S|\Z)", m.group(1), re.S | re.M)
    return re.sub(r"\s+", " ", m2.group(1).strip().strip("'\"|>-")).strip() if m2 else ""


def eff_lines(path, rd=None, hop=0, seen=()):
    rd = rd or (lambda p: read(p) if os.path.isfile(p) else None)
    t = rd(path)
    if t is None: return 0
    n = len(t.replace("\r\n", "\n").splitlines())
    if hop < IMPORT_HOPS:
        for imp in re.findall(r"^@(\S+\.md)\s*$", t, re.M):
            p = os.path.normpath(os.path.join(os.path.dirname(path), imp))
            if p not in seen: n += eff_lines(p, rd, hop + 1, seen + (path,))
    return n


def at_base(base, path):
    try: return sh("git", "show", f"{base}:{path}")
    except RuntimeError: return None


def merge_base(ref):
    try: return sh("git", "merge-base", ref, "HEAD").strip()
    except RuntimeError: return ref


def load_allow(text): return {l.strip() for l in text.splitlines() if l.strip() and not l.startswith("#")}


def check(a, files):
    bad = []
    try: base = merge_base(a.base); sh("git", "rev-parse", "--verify", base + "^{commit}")
    except RuntimeError: print(f"FAIL  base ref {a.base!r} not found; fetch it (fetch-depth 0)"); return 1
    rules = find_rules(files)
    allow_t, base_t = at_base(base, a.allow), at_base(base, a.baseline)
    boot = allow_t is None
    allow = load_allow(allow_t if not boot else (read(a.allow) if os.path.exists(a.allow) else ""))
    sizes_base = json.loads(base_t) if base_t else {}
    if boot: print("note  allowlist not at base: first adoption, trusting the PR copy")
    cur_allow = load_allow(read(a.allow)) if os.path.exists(a.allow) else set()
    cur_sizes = json.load(open(a.baseline)) if os.path.exists(a.baseline) else {}
    if not boot:
        grown = sorted(cur_allow - allow) + [f"baseline {k} {sizes_base.get(k, 0)} -> {v}" for k, v in sorted(cur_sizes.items()) if v > sizes_base.get(k, 0)]
        if grown and not a.allow_gate_change:
            bad.append(f"gate files changed upward vs base ({'; '.join(grown)}). Needs a `Lean-gate change: <reason>` line in the PR body and an owner review")
    allow_eff = allow if not a.allow_gate_change else cur_allow
    limits = sizes_base if not a.allow_gate_change else cur_sizes
    changed = set(sh("git", "diff", "--name-only", "-z", base, "HEAD").split("\0"))
    gtotal = 0
    for key in sorted(allow_eff - set(rules)): bad.append(f"{key}: named in the global allowlist but missing")
    for key, (path, bdir) in sorted(rules.items()):
        try: text = read(path); size = os.path.getsize(path)
        except OSError as e: bad.append(f"{path}: unreadable ({e.strerror or e})"); continue
        st, globs = parse_rule(text)
        if key in allow_eff:
            gtotal += size
            if size > a.cap: bad.append(f"{path}: global rule is {size} B, over the {a.cap} B cap")
            continue
        if st != "ok":
            why = "non-YAML scope header" if re.search(r"^#\s*Scope:", text[:400], re.M) else {"empty-paths": "empty `paths:`"}.get(st, "no YAML `paths:`")
            bad.append(f"{path}: {why}; it would load every session. Add `paths:` or list {key} in {a.allow}")
        under = [f[len(bdir):] for f in files if f.startswith(bdir)]
        for g in globs:
            try: hit = matcher(g); n = sum(1 for f in under if hit(f))
            except (re.error, ValueError) as e: bad.append(f"{path}: bad glob {g!r} ({e})"); continue
            if n == 0: bad.append(f"{path}: glob {g!r} matches no tracked file under {bdir or './'} (rule never loads)")
            elif path in changed and under and 100.0 * n / len(under) > a.broad: bad.append(f"{path}: glob {g!r} matches {n}/{len(under)} files (over {a.broad:g}%)")
        limit = max(a.cap, limits.get(key, 0))
        if path in changed and size > limit: bad.append(f"{path}: {size} B is over its limit {limit} B; split it into a short rule plus a skill")
    if gtotal > a.global_cap: bad.append(f"global rules total {gtotal} B, over the {a.global_cap} B cap")
    bad += check_docs(a, files, base)
    for line in bad: print("FAIL  " + line)
    print(f"rule-audit --check: {len(bad)} problem(s), {len(rules)} rules, {len(allow_eff)} global")
    return 1 if bad else 0


def check_docs(a, files, base):
    bad, total, btotal = [], 0, 0
    for f in files:
        name = os.path.basename(f)
        if name not in ("CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "SKILL.md") or not os.path.isfile(f): continue
        try: text = read(f)
        except OSError as e: bad.append(f"{f}: unreadable ({e.strerror or e})"); continue
        old = at_base(base, f); old_n = eff_lines(f, lambda p: at_base(base, p)) if old else 0
        cap = CAP_SKILL if name == "SKILL.md" else CAP_CLAUDE
        n = eff_lines(f)
        if n > cap and n > old_n: bad.append(f"{f}: {n} lines with imports (limit {cap}); move detail into a path-scoped rule, skill or references/ file")
        if name == "SKILL.md":
            d = desc_of(text); total += len(d); btotal += len(desc_of(old.replace("\r\n", "\n"))) if old else 0
            if len(d) > CAP_DESC and (not old or len(d) > len(desc_of(old))): bad.append(f"{f}: description is {len(d)} chars (limit {CAP_DESC})")
    base_total = sum(len(desc_of(t)) for p in files if os.path.basename(p) == "SKILL.md" and (t := at_base(base, p)))
    if total > max(a.skill_budget, base_total) and not a.allow_gate_change: bad.append(f"skill descriptions total {total} chars, over max(budget {a.skill_budget}, base {base_total}); every listing line is paid on every turn")
    return bad


def report(a, files):
    rules = find_rules(files)
    parsed = {}
    for k, (p, _) in rules.items():
        try: parsed[k] = parse_rule(read(p))
        except OSError as e: print(f"  UNREADABLE  {p}: {e.strerror or e}")
    rules = {k: v for k, v in rules.items() if k in parsed}
    always = [k for k, (s, _) in parsed.items() if s != "ok"]
    size = lambda k: os.path.getsize(rules[k][0])
    print(f"{len(rules)} rules, {len(always)} load at session start ({sum(size(k) for k in always)} bytes):")
    for k in always: print(f"  ALWAYS  {k}  {size(k)}B  ({parsed[k][0]})")
    for k, (s, globs) in parsed.items():
        under = [f[len(rules[k][1]):] for f in files if f.startswith(rules[k][1])]
        for g in globs:
            n = sum(1 for f in under if matcher(g)(f))
            if n == 0: print(f"  DEAD    {k}: {g} matches no tracked file")
            elif under and 100.0 * n / len(under) > a.broad: print(f"  BROAD   {k}: {g} matches {n}/{len(under)} files")
    skills = [p for p in files if os.path.basename(p) == "SKILL.md" and os.path.isfile(p)]
    print(f"{len(skills)} skills, descriptions total {sum(len(desc_of(read(p))) for p in skills)} chars (each is in context every turn)")
    for s in a.sample:
        loaded = [k for k, (st, g) in parsed.items() if st != "ok" or any(matcher(x)(s[len(rules[k][1]):] if s.startswith(rules[k][1]) else "") for x in g)]
        print(f"first read of {s}: {len(loaded)} rules, {sum(size(k) for k in loaded)} bytes")
        for k in loaded: print(f"    {k} {size(k)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--broad", type=float, default=40.0)
    ap.add_argument("--sample", nargs="*", default=[])
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--cap", type=int, default=4096)
    ap.add_argument("--global-cap", type=int, default=10240)
    ap.add_argument("--skill-budget", type=int, default=8000)
    ap.add_argument("--allow", default="scripts/context/rule-globals.txt")
    ap.add_argument("--baseline", default="scripts/context/rule-size-baseline.json")
    ap.add_argument("--allow-gate-change", default=os.environ.get("LEAN_GATE_CHANGE", ""))
    ap.add_argument("--write-baseline", action="store_true")
    a = ap.parse_args()
    try:
        files = tracked()
        if a.write_baseline:
            sizes = {k: os.path.getsize(p) for k, (p, _) in find_rules(files).items()}
            json.dump({k: s for k, s in sorted(sizes.items()) if s > a.cap}, open(a.baseline, "w"), indent=1)
            print(f"wrote {a.baseline}"); return 0
        if a.check: return check(a, files)
        report(a, files); return 0
    except Exception as e:
        print(f"FAIL  rule-audit crashed: {type(e).__name__}: {e}"); return 1


if __name__ == "__main__":
    sys.exit(main())

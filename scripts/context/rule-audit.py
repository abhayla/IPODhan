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
  5. CLAUDE.md, CLAUDE.local.md, AGENTS.md <= 200 lines and <= 25000 B (with @imports, 4 hops); SKILL.md <= 500 lines;
     a skill description <= 1536 chars. Files already over a limit may only shrink.
  6. skill descriptions (and agent descriptions in `.claude/agents/*.md`) in total stay within
     max(budget, total at the base tree); a PR may add up to --new-skill-chars of new descriptions; a rename
     or move nets to zero. Rules count their @imports (inline too); symlinked rules are resolved, a link
     leaving the repo fails; a changed link target counts as a changed rule.
  6b. frontmatter that a YAML parser rejects (unclosed quote, unquoted `: `, leading `*`) makes a rule load like
     no `paths:`, and fails a new or changed skill/agent. A rule deleted or moved out of rules/ must keep its text
     elsewhere (rule-removal). A skill's listing text is description + when_to_use (or its first body line).
  7. gate integrity: the allowlist and the baseline are read from the BASE commit (merge-base). A PR that
     adds an allowlist entry or raises/adds a baseline value fails unless that kind is overridden.
  8. --run-hooks (opt-in): runs the project's SessionStart/UserPromptSubmit hooks and fails when their stdout
     (it goes into context) exceeds --hook-cap bytes per event. It RUNS repo hooks (some have side effects):
     use a throwaway checkout. Without the flag the hooks are listed, not measured.
  Overrides are per kind, one `Lean-gate change: <kind> <reason>` line each in the PR body (CI passes the lines in
  env LEAN_GATE_CHANGE; or --allow-gate-change): kinds allowlist, baseline, skills-total, agents-total,
  hooks-total, rule-removal, commands-total. A reason needs at least 3 words. A line with no kind covers allowlist and baseline only. Everything an override lets through is
  printed as `NOTE  override[kind]`.
  CI should run the BASE branch copy of this script against the PR tree.

Glob semantics follow https://code.claude.com/docs/en/memory: `*.md` matches anywhere, `/*.md` only the
base folder, `**` crosses folders, `{a,b}` expands, `[..]` is a class, `paths` may be a YAML list or a
comma-separated string.
"""
import argparse, fnmatch, json, os, re, subprocess, sys

CAP_CLAUDE, CAP_SKILL, CAP_DESC, IMPORT_HOPS, CAP_DOC_BYTES = 200, 500, 1536, 4, 25000
RULE_RX = re.compile(r"(^|.*/)\.claude/rules/(.+\.md)$")
RULE_DIR_RX = re.compile(r"(^|.*/)\.claude/rules/.+")
AGENT_RX = re.compile(r"(^|.*/)\.claude/agents/[^/]+\.md$")
COMMAND_RX = re.compile(r"(^|.*/)\.claude/commands/.+\.md$")
KINDS = ("allowlist", "baseline", "skills-total", "agents-total", "hooks-total", "rule-removal", "commands-total", "retired")
CONTEXT_HOOK_EVENTS = ("SessionStart", "UserPromptSubmit")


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


def yaml_problem(fm):
    """Stdlib-only check of top-level `key: value` lines; reports only what a YAML parser rejects for sure
    (multi-line quotes and flow lists are fine when a later line closes them)."""
    lines = fm.split("\n")
    for n, line in enumerate(lines):
        m = re.match(r"^([A-Za-z_][\w-]*):[ \t]+(\S.*)$", line)
        if not m: continue
        k, v = m.group(1), m.group(2).strip()
        rest = "\n".join([v[1:]] + lines[n + 1:])
        if v[0] in "\"'":
            rx = r'(?<!\\)"' if v[0] == '"' else r"'(?!')"
            if v[0] == "'": rest = rest.replace("''", "\x00\x00")
            mm = re.search(rx, rest)
            tail = rest[mm.end():].split("\n", 1)[0] if mm else None
            if tail is None or not re.match(r"^\s*(#.*)?$", tail): return f"`{k}:` has an unclosed quote"
        elif v[0] in "*%@`" and not (k == "paths" and v[0] == "*"): return f"`{k}:` value starts with `{v[0]}` (needs quotes)"
        elif v[0] in "[{":
            if ({"[": "]", "{": "}"}[v[0]]) not in rest: return f"`{k}:` has an unclosed `{v[0]}`"
        elif v[0] not in "|>&!" and re.search(r": ", re.sub(r"\s#.*$", "", v)): return f"`{k}:` has an unquoted `: ` (quote the value)"
    return None


def parse_rule(text):
    """(status, globs). status 'ok' = scoped; 'no-frontmatter' | 'no-paths' | 'empty-paths' load every session."""
    m = re.match(r"---\n(.*?)\n---", text, re.S)
    if not m or re.search(r"^[ ]*\t", m.group(1), re.M) or yaml_problem(m.group(1)): return "no-frontmatter", []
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
        elif (RULE_DIR_RX.match(f) or re.match(r"(^|.*/)\.claude/rules$", f)) and os.path.islink(f) and os.path.isdir(f):
            bdir = f[:f.index(".claude/rules")]
            seen = set()
            for dp, dns, names in os.walk(f, followlinks=True):
                real = os.path.realpath(dp)
                if real in seen: dns[:] = []; continue
                seen.add(real)
                for n in names:
                    if n.endswith(".md"):
                        p = os.path.join(dp, n).replace(os.sep, "/")
                        out[p if bdir else p[len(".claude/rules/"):]] = (p, bdir)
    return out


def desc_of(text):
    """What the listing shows each turn: description + when_to_use (one 1536-char cap); with no description, the first body line."""
    m = re.match(r"---\n(.*?)\n---\n?(.*)", text, re.S)
    if m and re.search(r"^disable-model-invocation:\s*true", m.group(1), re.M): return ""
    def field(name):
        f = m and re.search(rf"^{name}:[ \t]*(.*?)(?=^\S|\Z)", m.group(1), re.S | re.M)
        return re.sub(r"\s+", " ", f.group(1).strip().strip("'\"|>-")).strip() if f else ""
    d = field("description")
    if not d and m: d = next((l.strip() for l in m.group(2).splitlines() if l.strip()), "")[:1536]
    return (d + " " + field("when_to_use")).strip()


def find_imports(text):
    """@path imports (whole-line or inline) outside code blocks and spans; docs: code spans are not evaluated."""
    text = re.sub(r"```.*?```|~~~.*?~~~", "", text, flags=re.S)
    text = re.sub(r"`[^`\n]*`", "", text)
    return re.findall(r"(?<![\w@/.:-])@((?!~)[\w./-]*[\w-])", text)


def eff_lines(path, rd=None, hop=0, seen=()):
    rd = rd or (lambda p: read(p) if os.path.isfile(p) else None)
    t = rd(path)
    if t is None: return 0
    n = len(t.replace("\r\n", "\n").splitlines())
    if hop < IMPORT_HOPS:
        for imp in find_imports(t):
            p = os.path.normpath(os.path.join(os.path.dirname(path), imp))
            if p not in seen: n += eff_lines(p, rd, hop + 1, seen + (path,))
    return n


def import_closure(path, hop=0, seen=None):
    """The file plus every file it @imports (up to IMPORT_HOPS), as repo-relative posix paths."""
    seen = set() if seen is None else seen
    seen.add(os.path.relpath(os.path.realpath(path), os.path.realpath(".")).replace(os.sep, "/"))
    if hop < IMPORT_HOPS:
        for imp in find_imports(read(path)):
            p = os.path.normpath(os.path.join(os.path.dirname(path), imp))
            if os.path.isfile(p): import_closure(p, hop + 1, seen)
    return seen


def eff_bytes(path, hop=0, seen=(), rd=None):
    """Own bytes plus the bytes of every file it @imports (loaded with it). rd(path) -> text or None (default: working tree)."""
    rd = rd or (lambda p: read(p) if os.path.isfile(p) else None)
    t = rd(path)
    if t is None: return 0
    n = len(t.encode())
    if hop < IMPORT_HOPS:
        for imp in find_imports(t):
            p = os.path.normpath(os.path.join(os.path.dirname(path), imp))
            if p not in seen and rd(p) is not None: n += eff_bytes(p, hop + 1, seen + (path,), rd)
    return n


def at_base(base, path):
    try: return sh("git", "show", f"{base}:{path}")
    except RuntimeError: return None


def merge_base(ref):
    try: return sh("git", "merge-base", ref, "HEAD").strip()
    except RuntimeError: return ref


def load_allow(text): return {l.strip() for l in text.splitlines() if l.strip() and not l.startswith("#")}


def parse_overrides(text):
    """`Lean-gate change:` lines -> {kind: reason}. A line with no known kind covers allowlist and baseline only."""
    out = {}
    for line in (text or "").splitlines():
        line = line.strip()
        if not line: continue
        head, _, rest = line.partition(" ")
        if head in KINDS: kinds, reason = [head], rest.strip()
        else: kinds, reason = ["allowlist", "baseline"], line
        if len(reason.split()) < 3: out.setdefault("_bad", []).append(line); continue
        for k in kinds: out[k] = reason
    return out


class Report:
    """Problems that fail the gate, and what an override let through (always printed)."""
    def __init__(self, overrides): self.ov, self.bad, self.let, self.used = overrides, [], [], set()

    def fail(self, msg): self.bad.append(msg)

    def gate(self, kind, msg):
        if kind in self.ov: self.used.add(kind); self.let.append(f"override[{kind}] ({self.ov[kind]}) let through: {msg}")
        else: self.bad.append(f"{msg}. Allowed only with a `Lean-gate change: {kind} <reason>` line in the PR body and an owner review")


def base_files(base):
    return [f for f in sh("git", "ls-tree", "-r", "--name-only", "-z", base).split("\0") if f]


def check(a, files):
    try: base = merge_base(a.base); sh("git", "cat-file", "-e", base)
    except RuntimeError: print(f"FAIL  base ref {a.base!r} not found; fetch it (fetch-depth 0)"); return 1
    ovs = parse_overrides(a.allow_gate_change)
    rep = Report({k: v for k, v in ovs.items() if k != "_bad"}); bad = rep.bad
    for line in ovs.get("_bad", []): bad.append(f"`Lean-gate change: {line}` needs a reason of at least 3 words")
    root = os.path.realpath(".")
    rules = find_rules(files)
    allow_t, base_t = at_base(base, a.allow), at_base(base, a.baseline)
    boot = allow_t is None
    allow = load_allow(allow_t if not boot else (read(a.allow) if os.path.exists(a.allow) else ""))
    sizes_base = json.loads(base_t) if base_t else {}
    if boot: print("note  allowlist not at base: first adoption, trusting the PR copy")
    cur_allow = load_allow(read(a.allow)) if os.path.exists(a.allow) else set()
    cur_sizes = json.load(open(a.baseline)) if os.path.exists(a.baseline) else {}
    if not boot:
        added = sorted(cur_allow - allow)
        if added: rep.gate("allowlist", f"allowlist entries added vs base: {', '.join(added)}")
        raised = [f"{k} {sizes_base.get(k, 0)} -> {v}" for k, v in sorted(cur_sizes.items()) if v > sizes_base.get(k, 0)]
        if raised: rep.gate("baseline", f"size baseline raised vs base: {'; '.join(raised)}")
    allow_eff = cur_allow if "allowlist" in rep.ov else allow
    limits = cur_sizes if "baseline" in rep.ov else sizes_base
    changed = set(sh("git", "diff", "--name-only", "-z", base).split("\0"))  # base vs working tree: staged edits count
    gtotal = 0
    for key in sorted(allow_eff - set(rules)): bad.append(f"{key}: named in the global allowlist but missing")
    for key, (path, bdir) in sorted(rules.items()):
        real = os.path.relpath(os.path.realpath(path), root).replace(os.sep, "/")
        linked = os.path.islink(path) or real != path
        if linked and real.startswith(".."): bad.append(f"{path}: link leaves the repo ({os.path.realpath(path)}); its text is outside review and the gate"); continue
        try: text = read(path); size = eff_bytes(path)
        except OSError as e: bad.append(f"{path}: unreadable ({e.strerror or e})"); continue
        st, globs = parse_rule(text)
        if key in allow_eff:
            gtotal += size
            if size > a.cap: bad.append(f"{path}: global rule is {size} B with imports, over the {a.cap} B cap")
            continue
        if st != "ok":
            why = "non-YAML scope header" if re.search(r"^#\s*Scope:", text[:400], re.M) else {"empty-paths": "empty `paths:`"}.get(st, "no YAML `paths:`")
            bad.append(f"{path}: {why}; it would load every session. Add `paths:` or list {key} in {a.allow}")
        under = [f[len(bdir):] for f in files if f.startswith(bdir)]
        parts = path.split("/")
        was_changed = bool(changed & (import_closure(path) | {"/".join(parts[:i]) for i in range(1, len(parts) + 1)}))
        for g in globs:
            try: hit = matcher(g); n = sum(1 for f in under if hit(f))
            except (re.error, ValueError) as e: bad.append(f"{path}: bad glob {g!r} ({e})"); continue
            if n == 0: bad.append(f"{path}: glob {g!r} matches no tracked file under {bdir or './'} (rule never loads)")
            elif was_changed and under and 100.0 * n / len(under) > a.broad: bad.append(f"{path}: glob {g!r} matches {n}/{len(under)} files (over {a.broad:g}%)")
        limit = max(a.cap, limits.get(key, 0))
        if was_changed and size > limit: bad.append(f"{path}: {size} B (with imports) is over its limit {limit} B; split it into a short rule plus a skill")
    if gtotal > a.global_cap: bad.append(f"global rules total {gtotal} B, over the {a.global_cap} B cap")
    check_removed_rules(a, files, base, rules, rep)
    check_retired(a, files, base, rep)
    check_docs(a, files, base, rep)
    check_listing_agents(a, files, base, rep)
    if a.run_hooks: check_hooks(a, files, rep)
    else:
        n = len(hook_commands(files))
        if n: print(f"note  {n} SessionStart/UserPromptSubmit hook command(s) inject their stdout into context; not measured (pass --run-hooks)")
    for k in sorted(set(rep.ov) - rep.used): print(f"note  override[{k}] was given but nothing needed it")
    for line in bad: print("FAIL  " + line)
    for line in rep.let: print("NOTE  " + line)
    print(f"rule-audit --check: {len(bad)} problem(s), {len(rep.let)} let through by override, {len(rules)} rules, {len(allow_eff)} global")
    return 1 if bad else 0


def check_removed_rules(a, files, base, rules, rep):
    """A rule deleted or moved out of .claude/rules must keep its text somewhere tracked (the 'missing rule' direction)."""
    gone = [f for f in base_files(base) if RULE_RX.match(f) and not os.path.lexists(f) and f not in files]
    if not gone: return
    pool = set()
    for f in files:
        if f.endswith((".md", ".mdc", ".txt")) and os.path.isfile(f): pool |= {re.sub(r"\s+", " ", l).strip() for l in read(f).splitlines()}
    for f in gone:
        body = re.sub(r"\A---\n.*?\n---\n?", "", (at_base(base, f) or "").replace("\r\n", "\n"), count=1, flags=re.S)
        lines = [re.sub(r"\s+", " ", l).strip() for l in body.splitlines()]
        lines = [l for l in lines if l and not l.startswith("# Scope")]
        miss = [l for l in lines if l not in pool]
        if lines and len(miss) > 0.2 * len(lines):
            rep.gate("rule-removal", f"{f} was removed or moved and {len(miss)}/{len(lines)} of its lines exist nowhere else (first: {miss[0][:70]!r}); move the text into a skill or doc, or archive it")


def check_retired(a, files, base, rep):
    """A retired skill, agent or command (other stack, dead doc) must not come back under .claude/."""
    base_list = load_allow(at_base(base, a.retired) or "")
    cur = load_allow(read(a.retired)) if os.path.exists(a.retired) else set()
    dropped = sorted(base_list - cur)
    if dropped: rep.gate("retired", f"retired entries removed vs base: {', '.join(dropped)}")
    for entry in sorted(cur if "retired" in rep.ov else base_list | cur):
        rx = re.compile(r"(^|.*/)\.claude/" + re.escape(entry) + ("" if entry.endswith("/") else "$"))
        back = [f for f in files if rx.match(f) and os.path.isfile(f)]
        if back: rep.gate("retired", f"{back[0]}: {entry} is retired; keep it under docs/, not .claude/")


def desc_totals(files, base, pred, desc=desc_of):
    """(head {path: len}, base {path: len}) of descriptions for files where pred(path)."""
    head = {f: len(desc(read(f))) for f in files if pred(f) and os.path.isfile(f)}
    old = {f: len(desc(t.replace("\r\n", "\n"))) for f in base_files(base) if pred(f) and (t := at_base(base, f)) is not None}
    return head, old


def listing_ratchet(a, rep, label, kind, head, old, budget):
    """Descriptions are in context every turn: total may not pass max(budget, base total) + the new-item allowance."""
    total, btotal = sum(head.values()), sum(old.values())
    new = max(0, sum(n for f, n in head.items() if f not in old) - sum(n for f, n in old.items() if f not in head))
    allow = min(new, a.new_skill_chars)
    if total > max(budget, btotal) + allow:
        rep.gate(kind, f"{label} descriptions total {total} chars, over max(budget {budget}, base {btotal}) + {allow} for new ones; every listing line is paid on every turn")
    elif total > max(budget, btotal): print(f"note  {label}: {new} chars of new descriptions ({total - max(budget, btotal)} over the base total) within the {a.new_skill_chars} allowance")


def check_docs(a, files, base, rep):
    for f in files:
        name = os.path.basename(f)
        if name not in ("CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "SKILL.md") or not os.path.isfile(f): continue
        try: text = read(f)
        except OSError as e: rep.fail(f"{f}: unreadable ({e.strerror or e})"); continue
        old = at_base(base, f); old_n = eff_lines(f, lambda p: at_base(base, p)) if old else 0
        cap = CAP_SKILL if name == "SKILL.md" else CAP_CLAUDE
        n = eff_lines(f)
        if n > cap and n > old_n: rep.fail(f"{f}: {n} lines with imports (limit {cap}); move detail into a path-scoped rule, skill or references/ file")
        if name != "SKILL.md":
            nb, old_b = eff_bytes(f), (eff_bytes(f, rd=lambda p: at_base(base, p)) if old else 0)
            if nb > CAP_DOC_BYTES and nb > old_b: rep.fail(f"{f}: {nb} B with imports (limit {CAP_DOC_BYTES} B); long lines count too")
        fm = re.match(r"---\n(.*?)\n---", text, re.S)
        if name == "SKILL.md" and fm and yaml_problem(fm.group(1)) and (not old or yaml_problem((re.match(r"---\n(.*?)\n---", old.replace("\r\n", "\n"), re.S) or [0, ""])[1] or "") is None):
            rep.fail(f"{f}: invalid YAML frontmatter ({yaml_problem(fm.group(1))}); Claude Code may drop the skill")
        if name == "SKILL.md":
            d = desc_of(text)
            if len(d) > CAP_DESC and (not old or len(d) > len(desc_of(old))): rep.fail(f"{f}: description is {len(d)} chars (limit {CAP_DESC})")
    is_skill = lambda f: os.path.basename(f) == "SKILL.md"
    head, old = desc_totals(files, base, is_skill)
    listing_ratchet(a, rep, "skill", "skills-total", head, old, a.skill_budget)


def check_listing_agents(a, files, base, rep):
    """Agent files: only the description is listed every turn (the body loads when the agent runs)."""
    is_agent = lambda f: bool(AGENT_RX.match(f))
    head, old = desc_totals(files, base, is_agent)
    for f, n in head.items():
        if n > CAP_DESC and n > old.get(f, 0): rep.fail(f"{f}: agent description is {n} chars (limit {CAP_DESC})")
        fm = re.match(r"---\n(.*?)\n---", read(f), re.S)
        if fm and yaml_problem(fm.group(1)) and f not in old: rep.fail(f"{f}: invalid YAML frontmatter ({yaml_problem(fm.group(1))})")
    listing_ratchet(a, rep, "agent", "agents-total", head, old, a.agent_budget)
    head, old = desc_totals(files, base, lambda f: bool(COMMAND_RX.match(f)))
    listing_ratchet(a, rep, "command", "commands-total", head, old, a.agent_budget)


def hook_commands(files):
    out = []
    for f in files:
        if not re.search(r"(^|/)\.claude/settings(\.local)?\.json$", f) or not os.path.isfile(f): continue
        try: cfg = json.load(open(f, encoding="utf-8-sig"))
        except (OSError, ValueError): continue
        for ev in CONTEXT_HOOK_EVENTS:
            for grp in (cfg.get("hooks") or {}).get(ev, []) or []:
                for h in grp.get("hooks", []) or []:
                    if h.get("type", "command") == "command" and h.get("command"): out.append((f, ev, h["command"], int(h.get("timeout", 30))))
    return out


def run_hook(cmd, ev, timeout):
    env = dict(os.environ, CLAUDE_PROJECT_DIR=os.getcwd())
    payload = json.dumps({"hook_event_name": ev, "cwd": os.getcwd(), "session_id": "rule-audit", "prompt": "hello", "source": "startup"})
    try: r = subprocess.run(cmd, shell=True, input=payload.encode(), capture_output=True, timeout=min(timeout, 20), env=env)
    except subprocess.TimeoutExpired: return None
    return len(r.stdout)


def check_hooks(a, files, rep):
    per = {}
    for f, ev, cmd, to in hook_commands(files):
        n = run_hook(cmd, ev, to)
        if n is None: print(f"note  hook timed out, not measured: {cmd[:80]}"); continue
        per[ev] = per.get(ev, 0) + n
        print(f"note  {ev} hook from {f} printed {n} B")
    for ev, n in sorted(per.items()):
        if n > a.hook_cap: rep.gate("hooks-total", f"{ev} hooks print {n} B into context, over the {a.hook_cap} B cap")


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
    agents = [p for p in files if AGENT_RX.match(p) and os.path.isfile(p)]
    print(f"{len(agents)} agents, descriptions total {sum(len(desc_of(read(p))) for p in agents)} chars (listed every turn)")
    for f, ev, cmd, _ in hook_commands(files): print(f"  HOOK    {ev} ({f}): {cmd[:90]}")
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
    ap.add_argument("--agent-budget", type=int, default=4000)
    ap.add_argument("--new-skill-chars", type=int, default=1200, help="description chars a PR may add in NEW skills/agents beyond the base total")
    ap.add_argument("--run-hooks", action="store_true", help="run SessionStart/UserPromptSubmit hooks and cap their stdout")
    ap.add_argument("--hook-cap", type=int, default=4096)
    ap.add_argument("--allow", default="scripts/context/rule-globals.txt")
    ap.add_argument("--baseline", default="scripts/context/rule-size-baseline.json")
    ap.add_argument("--retired", default="scripts/context/retired-context.txt")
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

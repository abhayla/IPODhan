#!/usr/bin/env python3
"""start-gate: `pre` = PreToolUse of start_thread and message_thread, `post` = PostToolUse of the tracker calls.

A hook has no tracker access, so the facts come from two files in the project's shared folder: facts.json,
written by the scheduled approach check, and rows.txt, the rows this project has just read or written.
Settings live in gate.json: without it, or switched off, the plugin does nothing.
Its own errors never block a call; missing or stale facts do block a new page fix.
"""
import datetime, json, os, re, sys

ROOT = os.environ.get("START_GATE_ROOT", "/mnt/project-files/start-gate")
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
# Short names of the rules in the approach document. gate.json "extra_rules" adds more without a new upload.
RULES = ["wrong-value", "delivery-first", "module3", "monday-five", "unproven-values", "modules12", "older-wait",
         "never-incorrect", "no-claude", "nothing-breaks", "value-check", "four-fixes", "spec-first", "all-ipos",
         "faults-written", "decisions-logged", "server-switches", "checks-match", "status", "no-reminders",
         "scheduled-checks", "docs-first", "delivery", "token-limit", "start-gate"]
KINDS = ["new-fix", "continue", "wrong-value", "release", "handover", "process", "spec", "measure", "info"]
NEVER_HELD = ("wrong-value", "release", "handover")  # an unrecorded row only warns for these
PREFIX = re.compile(r"^\s*(ANSWER|STATUS|INFO|HANDOVER):", re.I)
WIDEN = re.compile(r"\b(widen|extend|expand|broaden)\w*\b|\bin addition\b|\bas well as\b"
                   r"|\balso\s+(fix|add|build|cover|apply|include|handle|change|do|start)\b", re.I)
SCOPE = re.compile(r"\b(?:all|every)\s+(?:[\w-]+\s+){0,2}IPOs?\b", re.I)
# an instruction that names a whole class of IPOs; a plain answer that only mentions them is not one
ORDER = re.compile(r"(?:^|[.:;!?,]\s+|\bplease\s+|\bthen\s+)(apply|extend|run|roll|add|cover|include|build|fix|change)\b"
                   r"[^.?!\n]{0,60}?" + SCOPE.pattern, re.I | re.M)
PAGE = re.compile(r"^https://(www\.)?ipodhan\.com(/\S*)?$")
FORMAT = ('Put one line in the message: GATE kind=<%s> rule=<name> row=<tracker row>, plus page=<url> proof="..." '
          "for a wrong value, plus except=D<n> for an approved exception." % "|".join(KINDS))


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def append(name, line):
    os.makedirs(ROOT, exist_ok=True)
    with open(os.path.join(ROOT, name), "a", encoding="utf-8") as f:
        f.write(line + "\n")


def session_id(event):
    raw = os.environ.get("CLAUDE_CODE_REMOTE_SESSION_ID") or event.get("session_id") or ""
    return re.sub(r"[^A-Za-z0-9-]", "", raw.replace("cse_", "").replace("session_", ""))


def settings(sid):
    path = os.path.join(ROOT, "gate.json")
    if not os.path.exists(path):
        return None
    c = read_json(path, None)
    if not isinstance(c, dict):
        raise ValueError("gate.json is not a readable JSON object: the gate is off")
    tests = [s.replace("session_", "").replace("cse_", "") for s in c.get("test_sessions", [])]
    return c if c.get("enabled") is True or sid in tests else None


def strings(value):
    """Every string in the tool input, so the gate does not depend on the tools' field names."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, (dict, list)):
        for item in value.values() if isinstance(value, dict) else value:
            yield from strings(item)


def parse(text):
    line = re.search(r"^[\s`*>-]*GATE[ :]+(.*?)[`*\s]*$", text, re.M)
    if not line:
        return None
    fields = line[1].replace("\u201c", '"').replace("\u201d", '"')
    return {k.lower(): quoted or bare for k, quoted, bare in re.findall(r'(\w+)=(?:"([^"]*)"|([^\s"]+))', fields)}


def facts_problem(c):
    """(facts, None), or (None, why they cannot be used)."""
    facts = read_json(os.path.join(ROOT, "facts.json"), None)
    hours = c.get("max_facts_age_hours", 10)
    try:
        made = datetime.datetime.fromisoformat(facts["generated_at"].replace("Z", "+00:00"))
        age = (datetime.datetime.now(datetime.timezone.utc) - made).total_seconds() / 3600
        ok = (type(facts["reviewed_waiting"]) is int and type(facts["release_script_proven"]) is bool
              and -0.25 <= age <= hours)
    except (TypeError, KeyError, ValueError, AttributeError):
        ok = False
    if ok:
        return facts, None
    return None, (f"the facts file {ROOT}/facts.json is missing, unreadable or older than {hours} hours. Count the "
                  "reviewed fixes waiting and check the release script, then write it (README of the plugin).")


def standing_notes(c, kind, text):
    """What is broken right now and, at a replacement, whose findings to move. It informs, never blocks."""
    facts = read_json(os.path.join(ROOT, "facts.json"), None)
    usable, problem = facts_problem(c)
    lines = []
    if problem:
        try:
            made = datetime.datetime.fromisoformat(facts["generated_at"].replace("Z", "+00:00"))
            age = (datetime.datetime.now(datetime.timezone.utc) - made).total_seconds() / 3600
            lines.append(f"facts are {age:.0f} hours old, so broken rules may be missed." if age > c.get("max_facts_age_hours", 10)
                         else "the facts file is incomplete, so broken rules may be missed.")
        except (TypeError, KeyError, ValueError, AttributeError):
            lines.append("no readable facts file, so broken rules are unknown.")
    facts = facts if isinstance(facts, dict) else {}
    if usable:
        limit = c.get("max_waiting", 6)
        if usable["reviewed_waiting"] > limit:
            lines.append(f"{usable['reviewed_waiting']} reviewed fixes waiting, limit {limit}.")
        if isinstance(facts.get("broken"), list):
            lines += [str(line) for line in facts["broken"]]
    if kind == "handover":
        findings = facts.get("open_findings")
        findings = [f for f in findings if isinstance(f, dict)] if isinstance(findings, list) else []
        named = [f for f in findings if f.get("owner") and str(f["owner"]).lower() in text.lower()]
        if named:
            lines += [f'open finding "{f.get("finding")}" still shows {f["owner"]}: change its owner in this turn.'
                      for f in named]
        else:
            count = f" ({len(findings)} open findings)" if findings else ""
            lines.append(f"change the owner of any open finding that names the replaced thread{count}, "
                         "in the approach document, in this turn.")
    return lines


def known_row(row):
    facts = read_json(os.path.join(ROOT, "facts.json"), {})
    if isinstance(facts, dict) and isinstance(facts.get("rows"), list) and row in facts["rows"]:
        return True
    try:
        with open(os.path.join(ROOT, "rows.txt"), encoding="utf-8") as f:
            return row in f.read().split()
    except OSError:
        return False


def judge(tool, gate, text, c):
    """(refusal reason or None, note to show on a pass, the GATE fields)."""
    if gate is None:
        prefix = PREFIX.match(text)
        if prefix and prefix[1].upper() == "HANDOVER":
            gate = {"kind": "handover", "untagged": "1"}
        elif prefix and tool == "message_thread":
            gate = {"kind": "info"}
        else:
            return ("No GATE line, so this is refused. " + FORMAT +
                    " A pure answer, status or handover message only needs to start with ANSWER:, STATUS:, INFO: "
                    "or HANDOVER:."), "", {}
    kind, rule, row, exc = (gate.get(k, "") for k in ("kind", "rule", "row", "except"))
    notes = []

    def no(reason):
        return reason, "", gate

    if kind not in KINDS:
        return no("Unknown or missing kind=. " + FORMAT)
    if kind == "info":
        if tool != "message_thread":
            return no("kind=info is for messages only; a new thread is never an answer. " + FORMAT)
        if WIDEN.search(text) or ORDER.search(text):
            return no("This reads as an instruction that widens work, not an answer. Send it with kind=continue, "
                      "new-fix or an approved except=D<n>.")
        return None, "", gate
    if not gate.get("untagged"):
        rules = RULES + list(c.get("extra_rules", []))
        if rule not in rules and kind != "handover":
            return no("Missing or unknown rule=. Name the approach document rule this follows, one of: "
                      + ", ".join(rules))
        if not row:
            return no("Missing row=. " + FORMAT)
        if not known_row(row):
            warn = f"Row {row} is not among the rows read or written on the tracker. Check it exists."
            if kind in NEVER_HELD or c.get("row_check") == "warn":
                notes.append(warn)
            else:
                return no(f"Row {row} is not known to exist. Read it first (db_get issues/{row} on the tracker, or "
                          "create it), then repeat this call.")
    if kind == "continue" and tool != "message_thread":
        return no("kind=continue is for a message to a running thread. A new thread is new-fix or handover.")

    approved = None
    covering = [d for d, e in (c.get("exceptions") or {}).items() if row in e.get("rows", [])]
    if covering and not exc and kind not in NEVER_HELD:
        return no(f"Row {row} runs under an approved exception, so name it: except={covering[0]}. "
                  f'{covering[0]} approved only this: "{c["exceptions"][covering[0]].get("words", "")}"')
    if exc:
        approved = (c.get("exceptions") or {}).get(exc)
        if not approved:
            return no(f"{exc} is not a recorded exception in gate.json. An exception needs Abhay's approval and its "
                      "approved words recorded there.")
        words = approved.get("words", "")
        shown = f'{exc} approved only this: "{words}"'
        if row not in approved.get("rows", []):
            return no(f"{shown}. It covers row {', '.join(approved.get('rows', []))}, not {row}.")
        wider = WIDEN.search(text) or next((m for m in SCOPE.finditer(text) if m[0].lower() not in words.lower()), None)
        if wider:
            return no(f'"{wider[0]}" widens the approval. {shown}. Anything wider needs a new approval from Abhay.')
        notes.append(shown + ". Do nothing wider.")
    elif kind == "continue" and (WIDEN.search(text) or SCOPE.search(text)):
        return no("This widens the work. Widened work is a new-fix, or needs an approved except=D<n>.")

    if kind == "wrong-value":
        if not PAGE.match(gate.get("page", "")):
            return no("A wrong live value needs page=<its https://ipodhan.com/... address>.")
        if len(gate.get("proof", "")) < 10:
            return no('A wrong live value needs proof="what the page shows and what proves it wrong".')
    if kind == "new-fix" and not approved:
        facts, problem = facts_problem(c)
        if problem:
            return no("No new page fix: " + problem)
        limit = c.get("max_waiting", 6)
        if not facts["release_script_proven"]:
            return no("No new page fix until the release script has run one release correctly (D153).")
        if facts["reviewed_waiting"] > limit:
            return no(f"No new page fix: {facts['reviewed_waiting']} reviewed fixes wait for release, more than {limit}.")
    return None, " ".join(notes), gate


def pre(event, sid, c):
    tool = event.get("tool_name", "").rsplit("__", 1)[-1]
    if tool not in ("start_thread", "message_thread"):
        return None
    ti = event.get("tool_input") or {}
    parts = [s for k, s in ti.items() for s in strings(s) if k != "thread_id"] if isinstance(ti, dict) else []
    text = "\n".join(parts)
    line = parse(text)
    # without a GATE line, the longest string is the brief or message: a title must not hide its prefix
    reason, note, gate = judge(tool, line, text if line else max(parts, key=len, default=""), c)
    if not reason:
        note = "\n".join(([note] if note else []) + standing_notes(c, gate.get("kind"), text))
    try:
        append("log.jsonl", json.dumps({
            "at": datetime.datetime.now(IST).isoformat(timespec="seconds"), "session": sid, "tool": tool,
            "decision": "refuse" if reason else "pass",
            **{k: gate.get(k, "") for k in ("kind", "rule", "row", "except", "page", "proof")},
            "reason": reason or note, "thread_id": ti.get("thread_id", ""), "text": text[:600]}))
    except OSError as e:
        print(f"start-gate could not log: {e!r}", file=sys.stderr)
    if reason:
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                       "permissionDecisionReason": "START GATE: " + reason}}
    if note:
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": "START GATE: " + note}}
    return None


def post(event, sid, c):
    """Remember the tracker rows just read or written, so a new row needs no facts refresh."""
    ti = event.get("tool_input") or {}
    if not c.get("tracker") or c["tracker"] not in str(ti.get("slug") or ti.get("url") or ""):
        return None
    response = json.dumps(event.get("tool_response"), default=str)
    if event.get("tool_name", "").endswith("db_get"):
        paths = [] if re.search(r'exists\\*"\s*:\s*false', response) else [ti.get("path", "")]
    else:
        paths = [op.get("path", "") for op in ti.get("ops", []) if op.get("op") != "delete"]
        if re.search(r'"(isError|is_error)\\*"\s*:\s*true', response):
            paths = []
    for path in paths:
        found = re.fullmatch(r"issues/([\w.-]+)", path)
        if found and not known_row(found[1]):
            append("rows.txt", found[1])
    return None


def main():
    sid = ""
    try:
        mode = sys.argv[1]
        event = json.load(sys.stdin)
        sid = session_id(event)
        c = settings(sid)
        if c is None:
            return
        out = {"pre": pre, "post": post}[mode](event, sid, c)
        if out:
            print(json.dumps(out))
    except Exception as e:  # fail open, visibly
        print(f"start-gate failed open: {e!r}", file=sys.stderr)
        try:
            append("errors.log", f"{datetime.datetime.now(IST).isoformat(timespec='seconds')} session={sid} {e!r}")
        except OSError:
            pass
        sys.exit(1)


if __name__ == "__main__":
    main()

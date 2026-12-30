#!/usr/bin/env python3
"""start-gate: `pre` = PreToolUse of start_thread and message_thread, `post` = PostToolUse of the tracker calls.

A hook has no tracker access, so the facts come from two files in the project's shared folder: facts.json,
written by the scheduled approach check, and rows.txt, the rows this project has just read or written.
Settings live in gate.json: without it, or switched off, the plugin does nothing.
Its own errors never block a call; missing or stale facts do block a new page fix, but never make a finding overdue.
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


def now_stamp():
    return datetime.datetime.now(datetime.timezone.utc).timestamp()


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
    # stale or incomplete facts never block, but what they say about deadlines is still shown
    lines += deadline_notes(open_findings(facts), now_stamp())
    if kind == "handover":
        findings = open_findings(facts)
        named = [f for f in findings if f.get("owner") and str(f["owner"]).lower() in text.lower()]
        if named:
            lines += [f'open finding "{f.get("finding")}" still shows {f["owner"]}: change its owner in this turn.'
                      for f in named]
        else:
            count = f" ({len(findings)} open findings)" if findings else ""
            lines.append(f"change the owner of any open finding that names the replaced thread{count}, "
                         "in the approach document, in this turn.")
    return lines


def open_findings(facts):
    found = facts.get("open_findings") if isinstance(facts, dict) else None
    return [f for f in found if isinstance(f, dict)] if isinstance(found, list) else []


def moment(value):
    """A timestamp from a time with its offset, or None: a bare date or time is not a deadline."""
    try:
        when = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, AttributeError, ValueError):
        return None
    return when.timestamp() if when.tzinfo and "T" in value else None


def waiting_reason(finding, now):
    """What a finding waits for, or "". It needs a named reason (a dash is not one) and a look-again time still ahead."""
    reason = str(finding.get("waiting") or "").strip()
    again = moment(finding.get("look_again"))
    return reason if len(reason) >= 10 and again is not None and again > now else ""


def due_time(finding):
    return moment(finding.get("due"))


def overdue_findings(findings, now):
    return [f for f in findings if not waiting_reason(f, now) and due_time(f) is not None and due_time(f) < now]


def finding_rows(finding):
    return set(re.findall(r"[\w.-]+", str(finding.get("row") or "")))


def ist(stamped):
    return datetime.datetime.fromtimestamp(stamped, IST).strftime("%d %b, %H:%M IST")


def overdue_block(findings, kind, row, now):
    """Why this new work may not start while a finding is past its deadline, or None."""
    late = overdue_findings(findings, now)
    if not late or kind in NEVER_HELD or kind == "info" or any(row in finding_rows(f) for f in late):
        return None
    worst = sorted(late, key=due_time)
    shown = "; ".join(f'"{f.get("finding")}" (due {ist(due_time(f))}, row {", ".join(sorted(finding_rows(f))) or "none"}, '
                      f'owner {f.get("owner") or "nobody"})' for f in worst[:3])
    more = f" and {len(late) - 3} more" if len(late) > 3 else ""
    return (f"{len(late)} open finding(s) past the deadline: {shown}{more}. Until then only wrong-value, release, "
            "handover and work on an overdue finding's row may start. Work on it, or mark it waiting with a named "
            "reason and a look-again date (coordinator only) in the approach document's table and in facts.json.")


def deadline_notes(findings, now):
    lines = [f'overdue finding: "{f.get("finding")}" (due {ist(due_time(f))}, owner {f.get("owner") or "nobody"}).'
             for f in overdue_findings(findings, now)]
    lines += [f'waiting finding: "{f.get("finding")}": {waiting_reason(f, now)} '
              f'(look again {ist(moment(f["look_again"]))}).' for f in findings if waiting_reason(f, now)]
    unnamed = sum(1 for f in findings if str(f.get("waiting") or "").strip() and not waiting_reason(f, now))
    if unnamed:
        lines.append(f"{unnamed} finding(s) marked waiting without a named reason and a look-again time ahead: they count by their deadline.")
    undated = sum(1 for f in findings if not waiting_reason(f, now) and due_time(f) is None)
    if undated:
        lines.append(f"{undated} open finding(s) have no readable deadline, so they hold nothing.")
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


def tokens_root():
    return os.environ.get("TOKENS_ROOT") or os.path.join(ROOT, os.pardir, "tokens")


def stamp(value):
    try:
        return datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (TypeError, AttributeError, ValueError):
        return None


def row_usage(row):
    """(tokens, threads) recorded for a tracker row: each thread's token record, or the guard's count if higher.

    A thread belongs to the row when its record says so, or when a passed start_thread for the row carries its title
    and was logged within ten minutes of the thread's creation."""
    starts = []
    try:
        with open(os.path.join(ROOT, "log.jsonl"), encoding="utf-8") as f:
            for line in f:
                try:
                    e = json.loads(line)
                    if e["tool"] == "start_thread" and e["decision"] == "pass" and e["row"] == row:
                        titles = {e.get("title") or "", *str(e.get("text", "")).split("\n")} - {""}
                        starts.append((stamp(e["at"]), titles))
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
    except OSError:
        pass
    folder = os.path.join(tokens_root(), "sessions")
    total = threads = 0
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        record = read_json(os.path.join(folder, name), None)
        if not name.endswith(".json") or not isinstance(record, dict):
            continue
        made = stamp(record.get("created"))
        mine = record.get("row") == row or (made is not None and any(
            at is not None and abs(made - at) < 600 and record.get("title") in titles for at, titles in starts))
        if not mine:
            continue
        counted = read_json(os.path.join(tokens_root(), "guard", name), {})
        total += max(int(record.get("total_tokens") or 0), int(counted.get("estimate") or 0))
        threads += 1
    return total, threads


def over_limit(row, c, kind):
    """Why no more work may start on this row, or None."""
    limit = c.get("task_limit", 40_000_000)
    if not limit or not row:
        return None
    used, threads = row_usage(row)
    budget = read_json(os.path.join(ROOT, "budget.json"), {})
    allowed = max(limit, int(budget.get(row, 0)))
    if used < allowed or (kind == "release" and budget.get("live:" + row)):
        return None
    return (f"Row {row} has used about {used / 1e6:.1f}M tokens in {threads} threads; it may use {allowed / 1e6:.0f}M. "
            f"To go on, write over_limit_cause (why it cost this much) and over_limit_plan (the new plan) on "
            f"issues/{row} in one db_write, then repeat this call. Only a release already going live finishes without "
            "that: kind=release, once release_going_live (commit and time) is written on the row. Answers and status "
            "messages are not held.")


def save_budget(key, value):
    path = os.path.join(ROOT, "budget.json")
    budget = read_json(path, {})
    if value is None:
        budget.pop(key, None)
    else:
        budget[key] = value
    os.makedirs(ROOT, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(budget, f)


def grant(c, ti):
    """What a tracker write unlocks: a release going live, or one more limit for a written cause and new plan."""
    limit = c.get("task_limit", 40_000_000)
    for op in ti.get("ops", []):
        found = re.fullmatch(r"issues/([\w.-]+)", op.get("path", ""))
        data = op.get("data") or {}
        if found and ("release_going_live" in data or op.get("op") == "delete"):
            live = str(data.get("release_going_live") or "")
            proven = re.search(r"\b[0-9a-f]{7,40}\b", live) and re.search(r"\d{1,2}:\d{2}", live)
            save_budget("live:" + found[1], live if proven else None)
        if not limit or not found or op.get("op") == "delete" \
                or not all(str(data.get(k) or "").strip() for k in ("over_limit_cause", "over_limit_plan")):
            continue
        used = row_usage(found[1])[0]
        if used >= limit:
            save_budget(found[1], used + limit)


def judge(tool, gate, text, c):
    """(refusal reason or None, note to show on a pass, the GATE fields)."""
    if gate is None:
        prefix = PREFIX.match(text)
        if prefix and prefix[1].upper() == "HANDOVER":
            gate = {"kind": "handover", "untagged": "1"}
            if tool == "start_thread":
                named = re.search(r"\brow=([\w.-]+)", text)
                if not named:
                    return ("A HANDOVER: brief that starts a new thread must name its row, so it is counted. Add the "
                            "line: GATE kind=handover row=<tracker row>"), "", {}
                gate["row"] = named[1].rstrip(".")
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
    if not reason and gate.get("kind") != "info":
        facts, _ = facts_problem(c)
        if facts:
            reason = overdue_block(open_findings(facts), gate.get("kind"), gate.get("row", ""), now_stamp())
    if not reason and gate.get("kind") != "info":
        reason = over_limit(gate.get("row", ""), c, gate.get("kind"))
    if not reason:
        note = "\n".join(([note] if note else []) + standing_notes(c, gate.get("kind"), text))
    try:
        append("log.jsonl", json.dumps({
            "at": datetime.datetime.now(IST).isoformat(timespec="seconds"), "session": sid, "tool": tool,
            "decision": "refuse" if reason else "pass",
            **{k: gate.get(k, "") for k in ("kind", "rule", "row", "except", "page", "proof")},
            "reason": reason or note, "thread_id": ti.get("thread_id", ""), "title": str(ti.get("title", ""))[:200],
            "text": text[:600]}))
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
        else:
            grant(c, ti)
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

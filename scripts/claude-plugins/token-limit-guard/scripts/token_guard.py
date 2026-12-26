#!/usr/bin/env python3
"""token-limit-guard: `start` = SessionStart, `pre` = PreToolUse, `batch` = PostToolBatch,
`sent` = PostToolUse of message_coordinator, `stop` = Stop.

Settings and state live in the project's shared folder, so a project without tokens/limit.json is untouched.
No hook input carries a token total. Where the transcript is readable its usage lines are added up; otherwise
usage is estimated: model calls (one per tool batch) times a measured average, re-anchored on the sweep's
recorded total when there is one.
Fails open on every error of its own: a broken guard must never stop a rollback.
"""
import datetime, json, os, re, shlex, sys, time

ROOT = os.environ.get("TOKEN_GUARD_ROOT", "/mnt/project-files/tokens")
DEFAULTS = {"enabled": False, "handover_at": 20_000_000, "stop_at": 25_000_000,
            "per_call": 215_000, "sub_per_call": 100_000, "release_minutes": 120,
            "release_commands": [r"deploy-linux\.yml"], "tracker": "", "exempt_sessions": [],
            "release_start": r"(gh workflow run |gh api .*/dispatches|((node|bash) )?(\./)?scripts/release)",
            "release_script": r"(\./)?scripts/release",
            "coordinator_tools": ["mcp__hearthbot__start_thread"], "allowed_tools": [],
            "remind_every": 10, "denials_before_turn_end": 4, "stop_refusals": 2,
            "extra": {}, "test_sessions": {}}
USAGE_KEYS = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens")
HANDOVER = ("Finish only the small step you are on, commit and push, write the handover on your tracker row, cancel "
            "your scheduled wake-ups and PR subscriptions, then send the coordinator one message that starts "
            "\"HANDOVER READY\" with: row id, thread title, branch and head commit, next step in one line, wake-ups "
            "cancelled. After it, do nothing more on this work: a fresh thread takes over the branch.")

ALWAYS = {"ToolSearch"} | {"mcp__memory__memory_" + n for n in ("read", "list", "write", "append", "str_replace")} | {
    "mcp__hearthbot__" + n for n in ("message_coordinator", "post_message", "no_reply_needed",
                                     "update_progress_checklist", "react", "set_thread_resolved", "close_decision")} | {
    "mcp__claude-code-remote__unsubscribe_pr_activity"}
TRACKER_TOOLS = {"mcp__claude-artifacts__db_" + n for n in ("get", "write", "str_replace")}


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def session_id(event):
    raw = os.environ.get("CLAUDE_CODE_REMOTE_SESSION_ID") or event.get("session_id") or ""
    return re.sub(r"[^A-Za-z0-9-]", "", raw.replace("cse_", "").replace("session_", ""))


def limits(sid):
    """The limits for this session, or None when the guard does nothing for it."""
    path = os.path.join(ROOT, "limit.json")
    cfg = read_json(path, None)
    if not isinstance(cfg, dict):
        if os.path.exists(path):
            raise ValueError("limit.json exists but is not a readable JSON object: the guard is off")
        return None
    if not sid:
        return None
    c = {**DEFAULTS, **cfg}
    test = c["test_sessions"].get(sid)
    if not c["enabled"] and test is None:
        return None
    extra = int(c["extra"].get(sid, 0))
    c["handover_at"] += extra
    c["stop_at"] += extra
    for key in ("handover_at", "stop_at"):
        if test and key in test:
            c[key] = min(c[key], int(test[key]))  # a test entry can only tighten
    c["exempt"] = (sid in [s.replace("session_", "").replace("cse_", "") for s in c["exempt_sessions"]]
                   or bool(read_json(state_path(sid), {}).get("coordinator")))
    return c


def state_path(sid, agent=""):
    return os.path.join(ROOT, "guard", sid + (f".sub.{agent}" if agent else "") + ".json")


def count_transcript(sid, path):
    """Add up the usage lines written since the last call, for the thread and its subagents."""
    if not path or not os.path.isfile(path):
        return
    store = state_path(sid)[:-5] + ".transcript.json"
    data = read_json(store, {"files": {}})
    folder = os.path.join(path[:-6] if path.endswith(".jsonl") else path, "subagents")
    paths = [path] + ([os.path.join(folder, n) for n in os.listdir(folder) if n.endswith(".jsonl")]
                      if os.path.isdir(folder) else [])
    for name in paths:
        f = data["files"].setdefault(name, {"offset": 0, "sum": 0, "id": None, "last": 0})
        with open(name, "rb") as handle:
            handle.seek(f["offset"])
            for line in handle:
                if not line.endswith(b"\n"):
                    break
                f["offset"] += len(line)
                if b'"usage"' not in line:
                    continue
                try:
                    message = json.loads(line)["message"]
                    use = message["usage"]
                    total = sum(int(use.get(k) or 0) for k in USAGE_KEYS)
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
                # one reply is logged once per content block, on consecutive lines: count it once
                f["sum"] += total - (f["last"] if message.get("id") == f["id"] else 0)
                f["id"], f["last"] = message.get("id"), total
    data["total"] = sum(f["sum"] for f in data["files"].values())
    write_json(store, data)


def estimate(sid, c):
    main = read_json(state_path(sid), {}).get("calls", [])
    subs = []
    guard = os.path.join(ROOT, "guard")
    if os.path.isdir(guard):
        for name in os.listdir(guard):
            if name.startswith(sid + ".sub.") and name.endswith(".json"):
                subs += read_json(os.path.join(guard, name), {}).get("calls", [])
    record = read_json(os.path.join(ROOT, "sessions", sid + ".json"), None)
    since, base = 0.0, 0
    try:
        since = datetime.datetime.fromisoformat(record["last_activity"].replace("Z", "+00:00")).timestamp()
        base = int(record["total_tokens"])
    except (TypeError, KeyError, ValueError, AttributeError):
        since, base = 0.0, 0
    exact = read_json(state_path(sid)[:-5] + ".transcript.json", {}).get("total", 0)
    if exact:
        return max(exact, base)
    return (base + c["per_call"] * sum(t > since for t in main)
            + c["sub_per_call"] * sum(t > since for t in subs))


def marker(sid, state, used):
    """One file per warned thread, so the sweep and the delivery check can list any without a successor."""
    path = os.path.join(ROOT, "handover", sid + ".json")
    data = read_json(path, {})
    now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    if data.get("state") == "ready":
        return
    data.setdefault("warned_at", now)
    if data.get("state") != state:
        data.update(session=sid, state=state, at=now, estimate=used)
        if state == "ready":
            data["minutes_from_warning"] = round((datetime.datetime.fromisoformat(now)
                                                  - datetime.datetime.fromisoformat(data["warned_at"])).total_seconds() / 60, 1)
        write_json(path, data)


def handover_state(sid):
    return read_json(os.path.join(ROOT, "handover", sid + ".json"), {}).get("state")


def millions(n):
    return f"{n / 1e6:.1f}M"


def segments(command):
    """Split a shell command on && and ; only. None when it uses anything that could run something else."""
    if "`" in command or "$(" in command or "\\\n" in command:
        return None
    lex = shlex.shlex(command, posix=True, punctuation_chars="();<>|&\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = ""
    try:
        tokens = list(lex)
    except ValueError:
        return None
    out, cur = [], []
    for tok in tokens:
        if tok and set(tok) <= set("();<>|&\n"):
            if tok.strip("\n") not in ("&&", ";", ""):
                return None
            out.append(cur)
            cur = []
        else:
            cur.append(tok)
    out.append(cur)
    return [s for s in out if s]


def saving_git(words):
    if words[0] == "cd":
        return len(words) == 2
    if words[0] != "git":
        return False
    args = words[1:]
    if args[:1] == ["-C"]:
        args = args[2:]
    if not args:
        return False
    sub, rest = args[0], args[1:]
    if sub in ("status", "log", "diff", "rev-parse"):
        return not any(a.startswith(("--output", "--ext-diff")) for a in rest)
    if sub == "add":
        return True
    if sub == "commit":
        skip = False
        for a in rest:
            if skip:
                skip = False
                continue
            if a in ("-m", "--message"):
                skip = True
            elif a.startswith(("--no-verify", "--amend")) or re.match(r"-[A-Za-z]*n", a):
                return False
            elif re.match(r"-[A-Za-z]*m$", a):
                skip = True
        return True
    if sub == "push":
        opts = [a for a in rest if a.startswith("-")]
        refs = [a for a in rest if not a.startswith("-")]
        if any(o not in ("-u", "--set-upstream") for o in opts) or (refs and refs[0] != "origin"):
            return False
        return not any(re.search(r"^\+|:|^(refs/heads/)?(main|master)$|release/", r) for r in refs[1:])
    return False


def release_followup(words, c):
    """Commands that finish or roll back a deploy already under way."""
    joined = " ".join(words)
    if words[0] == "sleep":
        return len(words) == 2 and words[1].isdigit()
    if words[:2] == ["gh", "run"]:
        return words[2:3] in (["view"], ["list"], ["watch"], ["rerun"])
    script = words[1] if words[0] in ("node", "bash") and len(words) > 1 else words[0]
    if words[:3] == ["gh", "workflow", "run"] or re.match(c["release_script"], script):
        return any(re.search(p, joined) for p in c["release_commands"])
    if words[0] == "curl":
        flags_ok = all(a in ("-s", "-S", "-sS", "-I", "-sI", "-f", "-fsS") for a in words[1:] if a.startswith("-"))
        urls = [a for a in words[1:] if not a.startswith("-")]
        return flags_ok and bool(urls) and all(re.match(r"https://(staging\.)?ipodhan\.com(/|$)", u) for u in urls)
    return False


def in_release(sid, c):
    at = read_json(state_path(sid), {}).get("release_at", 0)
    return time.time() - at < c["release_minutes"] * 60


def allowed(event, sid, c):
    tool, ti = event.get("tool_name", ""), event.get("tool_input") or {}
    if tool in ALWAYS or tool in c["allowed_tools"]:
        return True
    if tool in TRACKER_TOOLS:
        return bool(c["tracker"]) and c["tracker"] in json.dumps(ti)
    release = in_release(sid, c)
    if release and tool in ("Read", "Grep", "Glob"):
        return True
    if tool == "Bash":
        parts = segments(ti.get("command", ""))
        saving = handover_state(sid) != "ready"  # once handed over, the branch belongs to the successor
        return bool(parts) and all((saving and saving_git(p)) or (release and release_followup(p, c))
                                   or p[0] == "cd" for p in parts)
    return False


def pre(event, sid, c):
    if event.get("tool_name") in c["coordinator_tools"] and not event.get("agent_id"):
        # only the coordinator has these tools: whoever calls one is never blocked, under any session id
        state = read_json(state_path(sid), {})
        state["coordinator"] = True
        write_json(state_path(sid), state)
        return None
    used = estimate(sid, c)
    handed_over = handover_state(sid) == "ready" and not in_release(sid, c)
    over = (used >= c["stop_at"] or handed_over) and not c["exempt"]
    state = read_json(state_path(sid), {})
    if not over:
        command = (event.get("tool_input") or {}).get("command", "")
        if event.get("tool_name") == "Bash" and re.match(r"\s*(cd \S+ && )?" + c["release_start"], command) \
                and any(re.search(p, command) for p in c["release_commands"]):
            state["release_at"] = time.time()
            write_json(state_path(sid), state)
        return None
    if allowed(event, sid, c):
        if state.get("denied"):
            state["denied"] = 0
            write_json(state_path(sid), state)
        return None
    state["denied"] = state.get("denied", 0) + 1
    write_json(state_path(sid), state)
    marker(sid, "blocked", used)
    if handover_state(sid) == "ready":
        reason = ("HANDOVER SENT: a fresh thread takes over this work, so this call is refused. "
                  "Answer the coordinator if asked, then end your turn.")
    else:
        reason = (f"TOKEN LIMIT: this thread has used about {millions(used)} of {millions(c['stop_at'])}. "
                  "Only these work now: git add/commit/push of your own branch (plain -m messages, no $( )), "
                  "tracker and memory writes, message_coordinator. " + HANDOVER +
                  " Do not retry this call or work around the guard.")
    if in_release(sid, c):
        reason += " A deploy you started is still in its window: gh run view/list/watch and a rollback dispatch also work."
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                  "permissionDecisionReason": reason}}
    if state["denied"] >= c["denials_before_turn_end"]:
        out.update({"continue": False, "stopReason": "Token limit reached; turn ended after repeated blocked calls."})
    return out


def batch(event, sid, c):
    path = state_path(sid, re.sub(r"[^A-Za-z0-9-]", "", event.get("agent_id") or ""))
    state = read_json(path, {})
    state.setdefault("calls", []).append(time.time())
    write_json(path, state)
    count_transcript(sid, event.get("transcript_path"))
    used = estimate(sid, c)
    main = read_json(state_path(sid), {})
    main.update(estimate=used, seen_at=time.time(),
                transcript_readable=os.path.isfile(event.get("transcript_path") or ""))
    write_json(state_path(sid), main)
    if used < c["handover_at"]:
        return None
    since = main.get("since_warning", c["remind_every"])
    main["since_warning"] = 0 if since >= c["remind_every"] else since + 1
    write_json(state_path(sid), main)
    if since < c["remind_every"]:
        return None
    if c["exempt"]:
        tail = "You are exempt from blocking; hand over to a fresh coordinator."
    elif handover_state(sid) == "ready":
        return None
    else:
        marker(sid, "warned", used)
        tail = f"At {millions(c['stop_at'])} everything except saving work and reporting is blocked. {HANDOVER}"
    return {"hookSpecificOutput": {"hookEventName": "PostToolBatch", "additionalContext":
            f"TOKEN WARNING: this thread has used about {millions(used)} (approximate). {tail}"}}


def sent(event, sid, c):
    text = str((event.get("tool_input") or {}).get("text", ""))
    if not c["exempt"] and not event.get("agent_id") and text.lstrip().startswith("HANDOVER READY"):
        marker(sid, "ready", estimate(sid, c))
    return None


def stop(event, sid, c):
    """A warned thread may not end its turn without telling the coordinator, up to stop_refusals times."""
    current = handover_state(sid)
    if c["exempt"] or current not in ("warned", "blocked"):
        return None
    state = read_json(state_path(sid), {})
    if state.get("stop_refused", 0) >= c["stop_refusals"]:
        marker(sid, "missing", estimate(sid, c))
        return None
    state["stop_refused"] = state.get("stop_refused", 0) + 1
    write_json(state_path(sid), state)
    return {"decision": "block", "reason": "HANDOVER READY has not been sent. " + HANDOVER}


def main():
    sid = ""
    try:
        mode = sys.argv[1]
        event = json.load(sys.stdin)
        sid = session_id(event)
        c = limits(sid)
        if c is None:
            return
        if mode == "start":
            state = read_json(state_path(sid), {})
            state["seen_at"] = time.time()
            write_json(state_path(sid), state)
            print(f"TOKEN-GUARD-ACTIVE: handover at {millions(c['handover_at'])}, stop at {millions(c['stop_at'])}.")
            return
        out = {"pre": pre, "batch": batch, "sent": sent, "stop": stop}[mode](event, sid, c)
        if out:
            print(json.dumps(out))
    except Exception as e:  # fail open, visibly
        print(f"token-limit-guard failed open: {e!r}", file=sys.stderr)
        try:
            with open(os.path.join(ROOT, "guard-errors.log"), "a", encoding="utf-8") as f:
                f.write(f"{datetime.datetime.now(datetime.timezone.utc).isoformat()} session={sid} {e!r}\n")
        except OSError:
            pass
        sys.exit(1)


if __name__ == "__main__":
    main()

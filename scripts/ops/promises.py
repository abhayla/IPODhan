#!/usr/bin/env python3
"""The promise list (D183): which dated promises were missed.

    python3 promises.py FILE... [--now 2026-12-27T09:00:00+05:30]

FILE is what db_list of the tracker's `promises` collection saved (as_file), or any JSON with the same documents.
A document: {"what", "row", "owner", "due", "done_at", "proof"}; times carry their offset. A promise is MISSED when
it is past due and not done, LATE when it was done after it was due, in the last 24 hours. A promise with no readable
due time is listed as UNDATED, never dropped. Last line: PROMISES open=N missed=N late=N undated=N
"""
import argparse, datetime, json

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


def moment(value):
    try:
        when = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (TypeError, AttributeError, ValueError):
        return None
    return when if when.tzinfo and "T" in value else None


def documents(value):
    """Promise documents wherever the saved file nests them: any object holding "what"."""
    if isinstance(value, list):
        for item in value:
            yield from documents(item)
    elif isinstance(value, dict):
        data = value.get("data") if isinstance(value.get("data"), dict) else value
        if "what" in data:
            yield {"id": value.get("id") or data.get("id") or "?", **data}
        else:
            for item in value.values():
                yield from documents(item)


def load(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    try:
        return list(documents(json.loads(text)))
    except ValueError:  # one document per line
        return list(documents([json.loads(x) for x in text.splitlines() if x.lstrip().startswith("{")]))


def judge(docs, now):
    lines, count = [], {"open": 0, "missed": 0, "late": 0, "undated": 0}

    def say(kind, p, extra):
        count[kind] += 1
        lines.append(f'{kind.upper():7} {p["id"]}: {p.get("what")} (row {p.get("row") or "none"}, '
                     f'owner {p.get("owner") or "nobody"}{extra})')

    for p in docs:
        due, done = moment(p.get("due")), moment(p.get("done_at"))
        shown = due and f"{due.astimezone(IST):%d %b %H:%M IST}"
        if not p.get("done_at"):
            count["open"] += 1
            if due is None:
                say("undated", p, "")
            elif due < now:
                say("missed", p, f", due {shown}")
        elif due and done and due < done and now - done < datetime.timedelta(hours=24) and done <= now:
            say("late", p, f", due {shown}, done {done.astimezone(IST):%d %b %H:%M IST}")
        elif done and done > now and due and due < now:  # --now replays a time before it was done
            count["open"] += 1
            say("missed", p, f", due {shown}")
    return lines + ["PROMISES " + " ".join(f"{k}={v}" for k, v in count.items())]


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--now")
    args = ap.parse_args()
    at = moment(args.now) if args.now else datetime.datetime.now(IST)
    if at is None:
        ap.error("--now needs a time with its offset")
    print("\n".join(judge([p for f in args.files for p in load(f)], at)))

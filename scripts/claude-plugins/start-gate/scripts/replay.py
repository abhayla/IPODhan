#!/usr/bin/env python3
"""Which logged passes would the finding deadlines have refused? Usage: replay.py <log.jsonl> <facts.json>

Each line is judged at its own time, against the findings' deadlines. A finding with a "found" time is not counted
for calls made before it existed. Read only."""
import datetime, json, sys

sys.dont_write_bytecode = True
from start_gate import open_findings, overdue_block, stamp


def main(log, facts_file):
    with open(facts_file, encoding="utf-8") as f:
        findings = open_findings(json.load(f))
    judged = refused = 0
    with open(log, encoding="utf-8") as f:
        for line in f:
            try:
                e = json.loads(line)
                at = stamp(e["at"])
                if e["decision"] != "pass" or at is None:
                    continue
                kind, row = e.get("kind", ""), e.get("row", "")
            except (ValueError, KeyError, TypeError, AttributeError):
                continue
            judged += 1
            existing = [x for x in findings if (stamp(x.get("found")) or 0) <= at]
            if overdue_block(existing, kind, row, at):
                refused += 1
                print(f'REFUSED {e["at"]} {e["tool"]} kind={kind} row={row}')
    print(f"{judged} logged passes judged, {refused} would have been refused")


if __name__ == "__main__":
    main(*sys.argv[1:])

# start-gate

A Claude plugin that refuses `start_thread` and `message_thread` calls that break the approach document
(https://claude.ai/artifact/G7E9idMZGw2UrZLuzpYvPc), row E-approach-start-gate, decision D171.

It is a plugin because a project cloud thread does not run hooks from `.claude/settings.json`, but loads the plugins
enabled on the claude.ai account (https://code.claude.com/docs/en/claude-projects). It uses a `PreToolUse` command
hook that answers `permissionDecision: "deny"` (https://code.claude.com/docs/en/hooks).

## The line a message carries

    GATE kind=<kind> rule=<rule> row=<tracker row> [page=<url> proof="..."] [except=D<n>]

| kind | use | extra | held by facts |
|---|---|---|---|
| `new-fix` | a new page fix | | yes, unless `except=` |
| `continue` | more of a running fix (message only) | no widening words | no |
| `wrong-value` | a wrong value on a live page | `page=` (https://ipodhan.com), `proof=` | never |
| `release` | release work | | never |
| `handover` | a fresh thread takes over | only `row=` | never |
| `process`, `spec`, `measure` | delivery system, specs, measuring | | no |
| `info` | answer or status (message only) | no `rule=` or `row=` | no |

A message that starts with `ANSWER:`, `STATUS:`, `INFO:` or `HANDOVER:` (colon needed) needs no GATE line. So does
a new thread whose brief starts with `HANDOVER:`. An instruction that names a whole class of IPOs is refused in an
answer or a continuation.

Rule names: `RULES` in `scripts/start_gate.py`, plus `extra_rules` in the settings.

## What it checks

- The rule is a known name and the row is one the project has read or written (`db_get` or `db_write` of
  `issues/<row>` on the tracker), or is listed in the facts. An unrecorded row only warns for wrong-value, release and
  handover.
- A new page fix is refused when the facts are missing, unreadable or older than 10 hours, when the release script
  has not run one release correctly, or when more than six reviewed fixes wait.
- An exception passes only when its D number is in the settings, for its rows, with no widening words
  ("widen", "extend", "also build", "all postponed IPOs" when the approved words do not say so). The approved words
  are shown back. A row
  listed in an exception needs `except=` for any new or continued work, so leaving it out does not escape the scope.
- Open findings past their deadline hold new work (next section).

## What it tells the coordinator on a pass (never blocks)

- One line per broken rule: reviewed fixes waiting over the limit, and every line in the facts' `broken` list.
- "facts are N hours old" (or missing) when the facts cannot be trusted, so silence means all is well.
- At a handover, the open findings (facts' `open_findings`, each `{"finding", "owner"}`) whose owner the brief names,
  or else a reminder to move the replaced thread's findings.

## Deadlines on findings (D183)

Each entry of the facts' `open_findings` is `{"finding", "owner", "row", "due", "waiting", "look_again"}`. `due` is a time with its
offset (`2026-12-28T10:00:00+05:30`). Once a finding's `due` has passed, every start and message is refused except
`wrong-value`, `release`, `handover`, answers and status messages, and work on the row of an overdue finding.

- A finding waits only with a `waiting` reason (10 characters or more: what it waits for) and a `look_again` time with
  its offset. Until then it holds nothing and is shown on every passing call. Once that time passes, or without both,
  it counts by its `due` again. Only the coordinator marks a finding waiting; the gate cannot check who wrote it.
- A finding with no readable `due` holds nothing; the count is shown.
- Missing, stale or incomplete facts never make a finding overdue; the call passes with a warning.
- The approach check rewrites `facts.json` from the findings table three times a day. To clear a block sooner, the
  coordinator changes the table and the same entry in `facts.json`; a change that is not in the table is undone.

`python3 scripts/replay.py <log.jsonl> <facts.json>` shows which logged passes the deadlines would have refused.

## Limit per task (D181)

A tracker row may use 40M tokens (`task_limit` in gate.json, 0 switches it off). At that total a new thread or a
continuation for the row is refused. It goes on when `over_limit_cause` and `over_limit_plan` are written on
`issues/<row>` in one `db_write`; that allows another 40M. Answers and status messages always pass. `kind=release` is
held too, except once `release_going_live` (the commit and the time) is written on the row, which the coordinator does
when the production deploy has started or all checks have passed. The gate cannot check who wrote it.
A `HANDOVER:` brief that starts a thread must name its row (`GATE kind=handover row=<row>`); a `HANDOVER:` message to
a running thread passes.

Counted: each thread's record in `tokens/sessions/` (or the token guard's count if higher) when the record names the
row, or the log holds a `start_thread` for the row with the thread's title within ten minutes of its creation.
Not counted: threads started before the log (26 Dec 2026 18:58 IST) unless their record names the row, renamed
threads, subtasks filed under another row, and a running thread with no
record yet.

`budget.json` can take a few seconds to appear after the cause and plan are written: the hook writes it to the shared
folder, a network mount, so a start sent in the same second can still be refused. Repeat the call.

## Files, all in `/mnt/project-files/start-gate/`

| file | written by | content |
|---|---|---|
| `gate.json` | coordinator | settings and the off switch |
| `facts.json` | the 06:00, 14:00 and 22:00 approach check | `generated_at`, `reviewed_waiting`, `release_script_proven`, `rows`, `broken`, `open_findings` (with `row`, `due`, `waiting`, `look_again`), `by`, `source` |
| `rows.txt` | the plugin | rows read or written on the tracker |
| `log.jsonl` | the plugin | every pass and refusal, IST |
| `budget.json` | the plugin | rows allowed past the limit |
| `errors.log` | the plugin | its own faults (a fault never blocks a call) |

Off: set `"enabled": false` in `gate.json`, or delete it. To try one session first, keep `enabled` false and put its
session id in `"test_sessions"`.

## Limits

- It checks what the message says, not what the work turns out to be. A new fix labelled `process`, `continue`
  or `handover` passes. The approach check compares `log.jsonl` with the document for that.
- Widening is found by words, so a widening phrased another way passes, and an innocent "extend" is refused.
- Whoever can write `gate.json` or `facts.json` can loosen the gate. The log and the approach check are the control.
- It does not cover scheduled tasks or `send_message` to other sessions.

## Install (once, by the account owner)

claude.ai/customize/plugins, then Add > Upload plugin, and choose `start-gate-0.3.1.zip`.

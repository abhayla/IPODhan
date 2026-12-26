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

## What it tells the coordinator on a pass (never blocks)

- One line per broken rule: reviewed fixes waiting over the limit, and every line in the facts' `broken` list.
- "facts are N hours old" (or missing) when the facts cannot be trusted, so silence means all is well.
- At a handover, the open findings (facts' `open_findings`, each `{"finding", "owner"}`) whose owner the brief names,
  or else a reminder to move the replaced thread's findings.

## Files, all in `/mnt/project-files/start-gate/`

| file | written by | content |
|---|---|---|
| `gate.json` | coordinator | settings and the off switch |
| `facts.json` | the 06:00, 14:00 and 22:00 approach check | `generated_at`, `reviewed_waiting`, `release_script_proven`, `rows`, `broken`, `open_findings`, `by`, `source` |
| `rows.txt` | the plugin | rows read or written on the tracker |
| `log.jsonl` | the plugin | every pass and refusal, IST |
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

claude.ai/customize/plugins, then Add > Upload plugin, and choose `start-gate-0.1.0.zip`.

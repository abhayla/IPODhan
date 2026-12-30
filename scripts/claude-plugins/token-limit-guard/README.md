# token-limit-guard

A Claude plugin that stops a project thread near a token limit (row E-token-limit-hook). A repository hook cannot do
this: project cloud threads do not run hooks from `.claude/settings.json`
(https://code.claude.com/docs/en/claude-projects). Plugins added to the claude.ai account do load into them.

## What it does

- About 20M: warns the thread to write its handover and send the coordinator `HANDOVER READY`. A Stop hook refuses to
  end the turn twice until that is sent, then records `missing`.
- After `HANDOVER READY`, or at about 25M: only git add/commit/push (not after the handover), memory and tracker
  writes, and reporting work. Four refused calls in a row end the turn.
- A deploy the thread started before the limit can be watched and rolled back for 120 minutes.
- One marker per warned thread in `tokens/handover/<session>.json` (`warned`, `ready`, `blocked`, `missing`).
- The coordinator is warned only: a session that calls a tool in `coordinator_tools` (`start_thread`) is exempt
  from then on, whatever its id. `exempt_sessions` adds others by id.
- Its own errors never block a call; they are logged to `tokens/guard-errors.log`.

## Install (once, by the account owner)

claude.ai/customize/plugins, then Add > Upload plugin, and choose the zip of this folder. Sessions started afterwards
load it, in every project. It does nothing in a project without `/mnt/project-files/tokens/limit.json`.

## Switching on

`/mnt/project-files/tokens/limit.json`. Test one thread first, everything else stays off:

```json
{ "enabled": false, "tracker": "<tracker slug>",
  "test_sessions": { "<session id without session_>": { "handover_at": 1000000, "stop_at": 2000000 } } }
```

Then `"enabled": true` for all threads. `"extra": {"<session id>": 5000000}` grants one thread more. Delete the file to
switch off.

Every key that may change is read from this file, so a change needs no new upload: `handover_at`, `stop_at`,
`per_call`, `sub_per_call`, `allowed_tools` (added to the built-in list), `coordinator_tools`, `release_commands`,
`release_start`, `release_script`, `release_minutes`, `remind_every`, `denials_before_turn_end`, `stop_refusals`.
The git commands allowed after a stop are fixed in the script on purpose.

## Did the guard run? (for the sweep)

For every session record whose `last_activity` is after the switch-on, and whose thread started after the upload:

- `tokens/guard/<id>.json` missing, or without `seen_at`: the guard did not run in that thread.
- `seen_at` more than 30 minutes older than `last_activity`: it stopped running there (30 minutes covers turns
  with no tool call).
- any line in `tokens/guard-errors.log` with `session=<id>`, or with an empty `session=`: it failed open; an empty
  one with `limit.json` in the text means the settings file is broken and nothing is guarded.

## How usage is measured

Project cloud threads keep no transcript file the hook can read (checked 26 Dec: `transcript_readable` false in every
cloud thread, and no transcript on disk), so usage is estimated: `per_call` per tool batch and `sub_per_call` per
subagent batch, re-anchored on the sweep's record when there is one. Measured in the token ledger: main-thread calls
in long sessions averaged 226k to 296k, a 12-call thread 155k, subagent calls 46k to 138k. An estimated stop can land
some millions early or late. A sweep that records running sessions narrows this without any new upload.

## Limits

- It cannot start the replacement thread; `HANDOVER READY` wakes the coordinator, who does.
- A thread could edit `limit.json` before it is blocked.
- A blocked thread that is still woken (PR events, scheduled messages) spends a little per wake.

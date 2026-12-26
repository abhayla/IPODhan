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
- A thread listed in `exempt_sessions` (the coordinator) is warned only.
- Its own errors never block a call; they are logged to `tokens/guard-errors.log`.

## Install (once, by the account owner)

claude.ai/customize/plugins, then Add > Upload plugin, and choose the zip of this folder. Sessions started afterwards
load it, in every project. It does nothing in a project without `/mnt/project-files/tokens/limit.json`.

## Switching on

`/mnt/project-files/tokens/limit.json`. Test one thread first, everything else stays off:

```json
{ "enabled": false, "tracker": "<tracker slug>", "exempt_sessions": ["<coordinator session id>"],
  "test_sessions": { "<session id without session_>": { "handover_at": 1000000, "stop_at": 2000000 } } }
```

Then `"enabled": true` for all threads. `"extra": {"<session id>": 5000000}` grants one thread more. Delete the file to
switch off. A new coordinator session must be added to `exempt_sessions`.

## How usage is measured

Exactly, from the transcript's usage lines, when the hook can read it (`transcript_readable` in
`tokens/guard/<session>.json` says whether). Otherwise estimated: 215k per model call and 100k per subagent call,
re-anchored on the sweep's record. Measured on 6 threads in the token ledger: 189k to 242k per call, 46k to 138k per
subagent call, so an estimated stop can land some millions early or late.

## Limits

- It cannot start the replacement thread; `HANDOVER READY` wakes the coordinator, who does.
- A thread could edit `limit.json` before it is blocked.
- A blocked thread that is still woken (PR events, scheduled messages) spends a little per wake.

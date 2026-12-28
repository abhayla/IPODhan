# Write path (M-WRITE)
Brief for threads. The module spec (rules, status, pending items) is [on its page](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1). Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P1. Read this first, then open only the ranges you need.

## Purpose
One guarded door for every write to ipos / ipo_details: schema check, source label, rank-rule winner, provenance. Doors run in shadow (log would-refuse counts) until a group's flag is set to enforce.

## Key files and entry points
- packages/shared/src/write-path/write-gate.ts: evaluateWrite :78, shadowGate :143, gateWrite :189 (the call a door makes), WriteGateRefusedError :170
- write-path/door-enforcement.ts:9-78: DOOR_GROUPS, ENFORCE_FLAG_BY_GROUP :13, doorGroupFor :53
- write-path/source-row-store.ts:7 saveSourceRow; field-rules.ts:44 validateFieldRules; db-lock.ts:57 renderApplySql (GUARDED_TABLES :23); legacy-cleanup.ts:36 planLegacyFills
- write-path/winner/resolve-winners.ts and rank-rules/rank-rule-store.ts:24 (see merge-rules.md)
- Doors: scraper/src/services/data-persister.ts (method upsertIPO, door 'data-persister.upsertIPO'); filing-persister.ts persistFilingExtraction (door 'filing-persister.persistFilingExtraction', gateWrite call ~:2253); packages/shared/src/repositories/ipo-repository.ts (update; 3900 lines); child-row-field-writer.ts:190 probeChildRow, :227 writeChildRowFields; scraper/src/services/create-provenance.ts:11
- Admin doors: packages/shared admin-* services, web/lib/admin, web/app/api/admin

## Decisions
D1 D5 D7 D8 D10 D14 D20 D23 D24 D31-prod-home D34 D48 D49 D50 D51 D54 D56 D57 D58. Enforcement order (D50): main merge, documents, fill jobs, status, admin.

### Added 22-23 Dec (state on main, 23 Dec 11:00 IST)
- D64 (OD-272): build approved (new-field preparation, spec top-up, block bad writes door by door). Old-row blank fill only for IPOs closed in the last month.
- D51-D55, D62: decided by the coordinator on 19 Dec, not by Abhay.
- Source order: [module 1 spec, section 1](https://claude.ai/artifact/BS57Mb4zp1HNCXnT6W8ru1#1-source-order).

## Gotchas
- Enforce flags are env vars read in door-enforcement.ts:13-18 (WRITE_GATE_ENFORCE_MAIN_MERGE/_DOCUMENTS/_FILL_JOBS/_STATUS/_ADMIN); a door enforces only when the value is 'enforce', else shadow. They are not in feature-flags.ts.
- A door in no group list (ipo-repository.update) stays shadow whatever the flags; a ratchet test fails if a new door is in neither list.
- gateWrite is fail-open on internal errors (counted, warned); only a clean refusal blocks (write-gate.ts:184).
- DB lock (db-lock.ts) is applied LAST, after every door enforces and every writer wraps its write.
- About 31 files write ipos/ipo_details directly (13 live, 18 tools): grep before adding a writer.

## Tests
`cd packages/shared && npx vitest run src/write-path`; `cd scraper && npx vitest run --config vitest.config.ts tests/unit/services/write-gate-enforce-doors.test.ts`

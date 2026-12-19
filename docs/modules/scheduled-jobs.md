# Scheduled jobs (M-JOBS)
Brief for threads. Anchors are start lines on main 008ecfeff (19 Dec 2026): re-grep the symbol before relying on a line. Decisions live in tracker `designlog/D<n>` (slug a9525931-8108-4ab2-adea-d312ef00780f); plan step P5. Read this first, then open only the ranges you need.

## Purpose
The scraper cycle and its due-step jobs: discovery, fills, closed-IPO reconcile, final subscription pass. Production runs `src/index.ts --source=all` under pm2, woken every 30 min.

## Key files and entry points
- scraper/src/index.ts: STEP_NAMES :193, SCRAPER_JOBS :461 (data|live|closed|opening|price), assertRequiredEnvForCycle :1413, main :1542, trigger* :2090-2489
- scraper/src/scheduler/due-step-cycle.ts:48-101 (discovery slots, market hours)
- scheduler/closed-ipo-job.ts:376 runClosedIpoJob (slot 22:00 IST, :794), closed-row-reconcile.ts:133 (max 8 attempts/day, 3 h gap), final-subscription-pass.ts:118, catch-up-cadence.ts:64
- scraper/src/services/field-plan-walk.ts, field-plan-generator.ts, *-fill.ts, *-pass.ts (e.g. price-band-pass.ts)
- scripts/scraper-wake.sh (pm2 wrapper, header :5-39)

## Decisions
None logged yet. Plan step P5 runs after the write door is guarded.

## Gotchas
- Closed-IPO job is deliberately not in DISCOVERY_SLOTS (closed-ipo-job.ts:787).
- --source=all needs ADMIN_API_TOKEN (index.ts:1413) and takes the scraper:cycle lock only under some conditions (scraper-wake.sh:161).
- Widening what jobs revisit before the door is enforced sends more unguarded writes (E1675).

## Tests
`cd scraper && npm run test:unit` or `npx vitest run --config vitest.config.ts tests/unit/scheduler`

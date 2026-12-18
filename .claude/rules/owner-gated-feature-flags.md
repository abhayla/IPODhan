---
name: owner-gated-feature-flags
description: >
  Governance for scraper feature flags: every ENABLE_* flag DEFAULTS OFF, new
  capabilities land their pure core first while the live enqueue/fetch/cron side
  is a deliberate §GATE no-op, and production activation is reserved as the
  owner's manual call — never auto-enabled by code or a deploy.
paths: ["scraper/src/**/*.ts"]
version: "1.0.0"
synthesized: true
private: false
---

# Owner-Gated Feature Flags (the §GATE governance convention)

Short rule (must-do lines). Full text, examples and rationale: skill `owner-gated-feature-flags-reference` (loads on demand).

## CRITICAL RULES

- MUST define every new boolean flag in `feature-flags.ts` as
  `process.env.ENABLE_<FEATURE> === 'true'` (defaults OFF); MUST default
  percentages to `'0'`. MUST NOT use a default-true or `!== 'false'` form.
- MUST land a new capability's pure core first and mark the live
  enqueue/fetch/cron side as a `§GATE` no-op until separately activated.
- MUST NOT auto-enable a gated flag or cron from code, a script, or a deploy —
  production activation is the owner's manual call.
- MUST keep the `§GATE` comment token verbatim so the gated boundary stays
  greppable across config, job, and scheduler files.

---
paths:
  - "web/lib/**"
  - "scraper/src/**"
  - "scripts/ops/**"
---

# Notifier Integration — Owner Alerts & Uptime Heartbeats

Short rule (must-do lines). Full text, examples and rationale: skill `notifier-integration-reference` (loads on demand).

## CRITICAL RULES

- MUST send owner alerts through Notifier's `/notify` with `X-Api-Key` — never bespoke per-project channel integrations
- MUST be fail-open: unset env → no-op; 2s timeout; never awaited; never throws
- MUST wire the canonical detectors: signup, unhandled-5xx, DB-down, boot-env
- MUST NOT use healthchecks.io / UptimeRobot / cron-ping.me / any external pinger — heartbeats go to Notifier
- MUST NOT put end-user PII in alert payloads

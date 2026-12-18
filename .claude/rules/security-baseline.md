---
description: "Security baseline: secrets, input validation, logging redaction, least privilege."
paths:
  - "web/lib/**"
  - "web/app/api/**"
  - "web/middleware.ts"
  - "web/instrumentation*.ts"
  - "web/next.config.mjs"
  - "web/sentry.*.config.ts"
  - "scraper/src/**"
  - "packages/shared/src/**"
  - "scripts/**"
  - ".github/workflows/**"
  - ".husky/**"
---

# Security Baseline

Short rule (must-do lines). Full text, examples and rationale: skill `security-baseline-reference` (loads on demand).

## Top-Level MUST NOTs

- MUST NOT commit secrets (API keys, tokens, passwords, certificates) to version control — if discovered, rotate before fixing history
- MUST NOT trust client-supplied data — the browser, mobile app, and SDK are all attacker-controllable
- MUST NOT disable security controls (CSRF, SSL verification, auth middleware, sandbox flags) to make tests or CI pass — fix the failing code instead

## CRITICAL RULES

- MUST NOT commit secrets — scan every PR with a secret detector
- MUST NOT trust any data crossing a trust boundary until validated
- MUST NOT disable security features to pass tests — fix the code or the test
- MUST NOT catch-and-ignore security exceptions — let them propagate to logging and alerting
- MUST run dependency vulnerability scans on every PR, not just on release
- MUST rotate any secret that appears in git history, even after force-push
- MUST NOT log full request/response bodies for auth, OTP, token, or profile endpoints; log field names or shapes, never raw values
- MUST route logging through one structured logger with field-level redaction; MUST NOT interpolate secrets into a log message string (redaction covers fields, not the formatted message)

# Scope: global

# Never-items and baseline safety (digest; must-dos: `security-baseline.md`, loads under code and workflow paths; full text: skill `security-baseline-reference`)

- Never without Abhay's word: `--no-verify`, `[skip ci]`, `ALLOW_UNMERGED_DEPLOY`, force-push or history rewrite, bypassing a deploy gate (`DEPLOY_ALLOW_LIVE_RUN`, `preflight_waiver`), any use of Fable.
- Never commit a secret (run `node scripts/check-staged-secrets.js` if husky is absent); never log secrets; use parameterized SQL and argv arrays.
- Validate everything that crosses a trust boundary; never disable a security control to make a test pass.
- Never GMP on a public page or API (OD-172).
- Production release rules: a fix is released only after the measured staging gate (skill `release-and-review-gates`).

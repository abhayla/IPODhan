---
description: Testing conventions and best practices.
paths: ["**/test_*", "**/*_test.*", "**/tests/**", "**/*.test.*", "**/*.spec.*"]
---

# Testing Rules

## FIRST Principles

Every test MUST satisfy all five FIRST properties (Ottinger & Schuchert, *Clean Code* appendix):

- **F**ast — unit tests run in milliseconds; if they're slow, developers skip them
- **I**ndependent — tests do not depend on execution order or shared mutable state
- **R**epeatable — same inputs yield same outputs on every run (no wall-clock / random / network dependency)
- **S**elf-validating — each test passes or fails with an explicit assertion; no manual inspection of output
- **T**imely — tests are written before or alongside the code they cover, not retrofitted weeks later

A test that violates any FIRST property is a bug in the test suite, not a stylistic preference.

## General Principles

1. **Test Isolation** — Each test should be independent; no shared mutable state
2. **Descriptive Names** — Test names should describe the scenario and expected outcome: `test_<method>_<condition>_<expected>` (Python), `should <verb> when <condition>` (JS)
3. **Arrange-Act-Assert (AAA)** — Structure tests clearly with setup, action, and verification
4. **One Assertion Focus** — Each test should verify one behavior (multiple asserts OK if related)
5. **No Test Interdependence** — Tests must pass in any order; use `--randomly` / `--randomize` to verify
6. **No Empty Assertions** — Every test MUST contain at least one meaningful assertion. Tests with no `assert` / `expect` / `verify`, or with trivial assertions (`assert True`, `expect(1).toBe(1)`) are bugs — they pass without testing anything
7. **CI Is Mandatory** — PRs MUST NOT merge with failing tests. MUST NOT use `--no-verify`, `[skip ci]`, or `[ci skip]` to bypass test gates. If a test blocks CI, fix the test — do not skip the gate

## Test Categories & Pyramid

| Category | Purpose | Speed | Target Ratio |
|----------|---------|-------|-------------|
| Unit | Individual functions/methods | Fast (ms) | ~70% of tests |
| Integration | Component interactions | Medium (seconds) | ~20% of tests |
| E2E | Full user flows | Slow (minutes) | ~10% of tests |

If E2E tests outnumber unit tests, the pyramid is inverted — refactor to push coverage down to unit level. Prefer unit tests for logic, integration tests for boundaries, E2E tests only for critical user flows.

## Running Tests

- Run targeted tests first (faster feedback)
- Run full suite before committing
- Use `-x` flag to stop on first failure when debugging

## Fixtures & Test Data

- Use factories/fixtures for test data — don't hardcode
- Clean up test data in teardown
- Use in-memory databases for unit tests where possible
- Mock external services (APIs, email, file systems)

## Handling Failures

- Distinguish real failures from flaky tests
- Fix flaky tests immediately — they erode confidence
- Never `@skip` or `@ignore` a test without a tracking issue
- Re-run flaky tests 2-3 times before investigating


## More (loaded on demand)

Flaky-test prevention, detection and quarantine, coverage, timeouts, parallel safety, mock drift, observability assertions and the structured test-output format: skill `testing-reference`.

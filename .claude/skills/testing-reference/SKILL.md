---
name: testing-reference
description: "Full testing procedures: flaky-test prevention, detection and quarantine, coverage, timeouts, parallel safety, mock drift, observability assertions and the structured test-output format. Use when writing, debugging or reviewing tests, quarantining a flaky test, or producing structured test results."
---

# Testing reference (moved verbatim from .claude/rules/testing.md, 18 Dec 2026)

The short rule stays in `.claude/rules/testing.md`; this is the rest of its text. The structured test-output format (stage gates, result values, failure entries) is in `structured-test-output.md` next to this file.

## Flaky Test Prevention

- **Use auto-wait over timeouts** — Never use `sleep(2)` or fixed delays. Use framework-provided waiters: `waitFor`, `eventually`, `toBeVisible`. Fixed delays are the #1 cause of flaky tests.
- **Isolate test state** — Each test gets its own database transaction, browser context, or temp directory. Never share mutable state across tests. Use `beforeEach` setup, not `beforeAll`.
- **Mock external dependencies** — Network calls to third-party APIs, email services, payment providers MUST be mocked. External service flakiness should not fail your tests.
- **Use deterministic test data** — No `random()`, no `Date.now()` in assertions, no reliance on database auto-increment order. Use factories with fixed seeds.
- **Control time** — Use clock mocking (`jest.useFakeTimers`, `freezegun`, `timecop`) for time-dependent logic. Never assert against wall clock time.
- **Avoid order dependence** — Tests MUST pass when run individually, in reverse order, or in random order. Use `--randomize` flag to verify.

## Flaky Test Detection & Quarantine

When a test fails intermittently, follow this workflow:

### Detection
```bash
# Python: run tests N times to identify flakes
pytest tests/ --count=5 -x  # (requires pytest-repeat)

# JavaScript: run tests with retries to find flakes
npx jest --forceExit --detectOpenHandles 2>&1 | grep -E "FAIL|PASS"

# Kotlin/Android: run connected tests multiple times
./gradlew :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.iterations=3

# Any framework: run full suite 3x, diff results
for i in 1 2 3; do pytest tests/ --tb=line -q 2>&1 | tail -5 >> run_$i.txt; done
diff run_1.txt run_2.txt
```

### Classification

| Pattern | Likely Cause | Fix |
|---------|-------------|-----|
| Fails on CI but passes locally | Environment difference (timing, resources) | Use auto-wait, increase CI resources |
| Fails randomly ~10% of runs | Race condition or shared state | Isolate state, add synchronization |
| Fails only when run with other tests | Test pollution (shared DB, global state) | Reset state in beforeEach/teardown |
| Fails at specific times | Time-dependent logic | Mock clocks, avoid real timestamps |
| Fails after N minutes | Timeout or resource leak | Fix leak, increase timeout with logging |

### Quarantine Workflow

1. **Tag the flaky test** — mark with metadata so CI tracks it separately:
   ```python
   # Python
   @pytest.mark.flaky(reruns=3, reason="JIRA-1234: intermittent timeout")

   # JavaScript
   test.retry(3)  // Jest/Vitest

   # Kotlin
   @RepeatedTest(3)  // or @FlakyTest annotation
   ```
2. **Log a tracking issue** — every quarantined test MUST have a linked issue
3. **Separate CI reporting** — flaky tests run but don't block the pipeline:
   ```yaml
   # GitHub Actions: separate flaky test job
   flaky-tests:
     continue-on-error: true
     steps:
       - run: pytest -m flaky --reruns 3
   ```
4. **Fix within 1 sprint** — quarantine is temporary, not permanent. Review weekly.
5. **Remove quarantine after fix** — verify with 10+ consecutive clean runs

### Metrics to Track

| Metric | Healthy | Action Needed |
|--------|---------|---------------|
| Flaky test count | < 3% of suite | Prioritize fixes if > 5% |
| Mean time to fix flake | < 1 sprint | Escalate if backlog grows |
| Tests in quarantine | < 10 | Review quarantine list weekly |
| False failure rate in CI | < 2% | Investigate if > 5% |

## Coverage Regression Prevention

- Coverage MUST NOT decrease on a PR. Use ratcheting: the new coverage must be >= the previous value.
- Enforce via CI: `--cov-fail-under` (pytest), `coverageThreshold` (Jest/Vitest), `jacocoTestReport` minimum.
- New/changed code MUST have >= 80% line coverage and >= 70% branch coverage.
- Security-critical paths (auth, payment, crypto) MUST have >= 90% coverage — no exceptions.

## Test Timeouts

- Unit tests: MUST complete in < 5 seconds per test. Flag any unit test exceeding 2 seconds.
- Integration tests: MUST complete in < 30 seconds per test.
- E2E tests: MUST complete in < 5 minutes per test.
- Set framework-level defaults: `timeout = 5000` (Vitest/Jest), `--timeout=5000` (pytest-timeout).
- If a test needs a longer timeout, it belongs in a higher test category — not a longer timeout.

## Parallel Test Safety

- Tests MUST be safe to run in parallel (`pytest-xdist`, `jest --maxWorkers`, `vitest --pool=threads`).
- MUST NOT rely on fixed port numbers, shared temp files, or global singletons across tests.
- Database tests MUST use per-test transactions or isolated schemas — never a shared database state.
- If a test cannot run in parallel, mark it explicitly (`@pytest.mark.serial`, `test.concurrent.skip`).

## Security Testing

- Auth/authorization endpoints MUST have tests for: no token (401), expired token (401), wrong scope (403), valid token (200).
- Input validation endpoints MUST have tests for: SQL injection payloads, XSS strings, oversized payloads, malformed JSON.
- Payment/financial endpoints MUST have tests for: negative amounts, zero amounts, currency edge cases, idempotency.
- New security-critical paths without tests MUST block the PR.

## Mock Drift Prevention

- Unit-level mocks MUST match the real implementation's return type/shape. Use typed mocks where possible (`jest.mocked<T>()`, `mocker.patch() -> MagicMock(spec=RealClass)`).
- Periodically verify mocks against real implementations — run integration tests alongside unit tests in CI.
- When a real API changes, update all mocks that reference it in the same PR. Never change an API without updating its mocks.
- Contract tests (Pact/Specmatic) MUST be used for cross-service API boundaries — unit mocks alone are insufficient.

## Test Pollution Detection

- Run tests with `--randomly` (pytest-randomly) or `--randomize` (Jest) in CI at least weekly.
- When a test fails only when run with other tests, isolate it: run the failing test alone, then with its predecessor. Fix the shared state leak.
- MUST NOT use `beforeAll` / `session`-scoped fixtures for mutable state — use `beforeEach` / `function`-scoped instead.

## Warnings as Signals

- `ResourceWarning` (unclosed files/connections), `DeprecationWarning`, and framework warnings MUST NOT be ignored.
- Configure `-W error::ResourceWarning` (Python) or equivalent to promote resource leaks to failures.
- Review `DeprecationWarning` before each major dependency upgrade — they signal upcoming breakage.

## Documentation

- Add brief comments explaining non-obvious test setups
- Document test fixtures and their purpose
- Keep test helper functions close to where they're used

## Observability Verification

### Structured Log Assertions

Verify logs emitted during test execution contain required fields:

```python
# Assert structured logs have required fields
def assert_structured_log(log_line):
    log = json.loads(log_line)
    required_fields = ["timestamp", "level", "service", "trace_id", "message"]
    for field in required_fields:
        assert field in log, f"Structured log missing '{field}'"

    # No PII in logs
    pii_patterns = ["password", "ssn", "credit_card", "secret"]
    log_str = json.dumps(log).lower()
    for pattern in pii_patterns:
        assert pattern not in log_str, f"PII field '{pattern}' found in log"
```

### Correlation ID Flow

Every request must carry a consistent trace/correlation ID across all services:

```python
def test_correlation_id_propagated():
    corr_id = "test-corr-" + str(uuid.uuid4())
    response = client.get("/api/users", headers={"X-Correlation-ID": corr_id})

    # Response should echo correlation ID
    assert response.headers.get("X-Correlation-ID") == corr_id

    # Logs should contain the same correlation ID
    logs = get_captured_logs()
    corr_logs = [l for l in logs if corr_id in l]
    assert len(corr_logs) > 0, "Correlation ID not found in service logs"
```

### Metrics Emission

Verify that custom metrics are emitted during operations:

```python
def test_request_metrics_emitted():
    # Make a request
    response = client.get("/api/users")

    # Check Prometheus/OpenTelemetry metrics endpoint
    metrics = client.get("/metrics").text
    assert 'http_requests_total{method="GET",path="/api/users"' in metrics
    assert 'http_request_duration_seconds' in metrics
```


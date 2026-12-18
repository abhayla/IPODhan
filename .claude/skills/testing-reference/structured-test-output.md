# Structured test output (moved verbatim from .claude/rules/testing.md)

## Structured Test Output

All verification skills (`auto-verify`, `fix-loop`, `android-run-e2e`, `playwright`, `flutter-e2e-test`, `verify-screenshots`, `perf-test`, `contract-test`, `code-quality-gate`, `db-migrate-verify`) MUST produce a machine-readable JSON summary alongside their human-readable report. This enables stage gates to programmatically determine pass/fail.

### Output Format

Write to `test-results/{skill-name}.json` after each verification run:

```json
{
  "skill": "auto-verify",
  "timestamp": "2026-03-14T10:30:00Z",
  "result": "PASSED",
  "summary": {
    "total": 42,
    "passed": 40,
    "failed": 0,
    "skipped": 2,
    "flaky": 0
  },
  "quality_gate": "PASSED",
  "contract_check": "SKIPPED",
  "perf_baseline": "SKIPPED",
  "failures": [],
  "warnings": ["2 tests skipped: test_legacy_api, test_deprecated_endpoint"],
  "duration_ms": 12340
}
```

### Result Values

**CRITICAL:** The field name `result` is the canonical gate signal. All skills
MUST use `result` (not `status`, `verdict`, or `outcome`). Downstream gate
checks parse this exact field name. Changing it breaks the entire pipeline.

| Field | Values | Meaning |
|-------|--------|---------|
| `result` | `PASSED`, `FAILED`, `FIXED` | Overall verification outcome |
FLAKY tests are reported as FAILED with `flaky_detected: true`. There is no separate FLAKY result — flaky is a failure category, not an acceptable outcome.

| `quality_gate` | `PASSED`, `WARNED`, `FAILED`, `SKIPPED` | Code quality check result |
| `contract_check` | `PASSED`, `FAILED`, `SKIPPED` | Contract test result |
| `perf_baseline` | `PASSED`, `REGRESSED`, `SKIPPED` | Performance baseline comparison |

### Failure Entry Format

```json
{
  "test": "test_create_user",
  "category": "ASSERTION_FAILURE",
  "file": "tests/test_users.py:42",
  "message": "Expected status 201, got 422",
  "confidence": "HIGH"
}
```

### Stage Gate Usage

The stage gate aggregator is the SINGLE source of truth for pipeline pass/fail decisions. Individual skill results are inputs to the aggregator, not standalone verdicts. No downstream stage should read a single skill's JSON file to make a go/no-go decision — the aggregator's output is the only authoritative verdict.

Downstream stages read ALL `test-results/*.json` files to determine if verification passed:

```bash
# Aggregate ALL verification results — the union of failures determines the verdict
python -c "
import json, glob, sys, os

result_files = glob.glob('test-results/*.json')
if not result_files:
    print('ERROR: No test-results/*.json files found — cannot determine verification status')
    sys.exit(1)

results = []
for f in result_files:
    try:
        results.append(json.load(open(f)))
    except (json.JSONDecodeError, KeyError) as e:
        print(f'ERROR: Could not parse {f}: {e}')
        sys.exit(1)

# Check for contradictory results across skills
statuses = {r['skill']: r['result'] for r in results}
pass_skills = {s for s, v in statuses.items() if v in ('PASSED', 'FIXED')}
fail_skills = {s for s, v in statuses.items() if v == 'FAILED'}

# Detect contradictions: if skill A says PASSED but skill B says FAILED for overlapping concerns
contradictions = []
if 'auto-verify' in pass_skills and 'contract-test' in fail_skills:
    contradictions.append('auto-verify reports PASSED but contract-test reports FAILED — investigate API compatibility')
if 'auto-verify' in pass_skills and 'perf-test' in fail_skills:
    contradictions.append('auto-verify reports PASSED but perf-test reports FAILED — investigate performance regression')

# Report all failures (union, not first-match)
all_failures = []
for r in results:
    if r['result'] == 'FAILED':
        all_failures.append(r)
        print(f\"BLOCKED: {r['skill']} — {r['result']}\")
        for failure in r.get('failures', []):
            print(f\"  - {failure.get('test', 'unknown')}: {failure.get('message', 'no message')}\")

for c in contradictions:
    print(f'CONTRADICTION: {c}')

if all_failures or contradictions:
    print(f'\\nTotal blocked skills: {len(all_failures)}, contradictions: {len(contradictions)}')
    sys.exit(1)

print(f'All {len(results)} verification gates passed')
"
```

The aggregator MUST read ALL JSON files and report the union of failures. Skipping a file or stopping at the first failure masks downstream problems.

### Directory Convention

```
test-results/           # gitignored — generated per run
  auto-verify.json
  fix-loop.json
  code-quality-gate.json
  contract-test.json
  perf-test.json
  db-migrate-verify.json
```

Add `test-results/` to `.gitignore` — these are ephemeral per-run artifacts.

### Screenshot Proof Archive

When `--capture-proof` is enabled (default: true), E2E/UI tests capture
screenshots on every test (pass and fail) as visual evidence. Use
`--no-capture-proof` to disable. The archive is run-scoped and ephemeral.

If the project has no E2E/UI tests, `--capture-proof` is a no-op — the manifest
will have an empty `screenshots` array and visual review will SKIP (not block).

#### run_id Format

Format: `{ISO-8601-timestamp}_{7-char-git-sha}`

Examples:
- `2026-03-17T14:30:12Z_abc1234`
- `2026-03-17T09:15:00Z_f7e2a91`
- `2026-01-05T22:00:45Z_0d3c8b2`

The short SHA is always 7 characters (git's default `--short` length). The
timestamp uses UTC with seconds precision. No colons in the timestamp when
used as a directory name — replace `:` with `-` for filesystem safety:
`2026-03-17T14-30-12Z_abc1234`.

#### Directory Convention

```
test-evidence/                  # gitignored — generated per pipeline run
  {run_id}/                     # e.g., 2026-03-17T14-30-12Z_abc1234
    screenshots/                # All captured screenshots (PNG, max 1440x900)
      {test_name}.pass.png
      {test_name}.fail.png
      {test_name}.{platform}.pass.png  # Multi-platform runs
      {test_name}.iter{N}.fail.png     # Fix-loop iteration screenshots
    manifest.json               # Index of all screenshots
    visual-review.json          # AI multimodal review verdicts
```

Add `test-evidence/` and `test-results/` to `.gitignore`.

**Screenshot format:** PNG, max resolution 1440x900 (for optimal multimodal
token cost ~1,728 tokens/image). Downscale larger screenshots before archiving.

**Retention:** `/test-pipeline` (skill-at-T0) cleans `test-evidence/` at pipeline start.
For manual runs, only the most recent 3 `{run_id}` directories are kept —
older runs are deleted automatically when a new run starts.

#### Manifest Schema

Written by `tester-agent` after test execution. Field types annotated.

```json
{
  "run_id": "2026-03-17T14-30-12Z_abc1234",
  "capture_proof": true,
  "platforms": ["playwright-chromium", "maestro-android"],
  "screenshot_count": 50,
  "screenshots": [
    {
      "test": "test_login_success",
      "file": "tests/e2e/test_auth.py::test_login_success",
      "result": "PASSED",
      "verdict_source": "screenshot",
      "screenshot": "screenshots/test_login_success.pass.png",
      "platform": "playwright-chromium",
      "timestamp": "2026-03-17T14:30:12Z",
      "iteration": null,
      "visual_expectation": "Login form with email and password fields, submit button enabled"
    },
    {
      "test": "test_checkout_flow",
      "file": "tests/e2e/test_checkout.py::test_checkout_flow",
      "result": "FAILED",
      "verdict_source": "screenshot",
      "screenshot": "screenshots/test_checkout_flow.iter2.fail.png",
      "platform": "playwright-chromium",
      "timestamp": "2026-03-17T14:30:45Z",
      "iteration": 2,
      "visual_expectation": null
    },
    {
      "test": "test_calculate_total",
      "file": "tests/unit/test_math.py::test_calculate_total",
      "result": "PASSED",
      "verdict_source": "exit_code",
      "screenshot": null,
      "platform": "pytest",
      "timestamp": "2026-03-17T14:30:50Z",
      "iteration": null,
      "visual_expectation": null
    }
  ]
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `run_id` | string | yes | Pipeline run identifier |
| `capture_proof` | boolean | yes | Always `true` when manifest exists |
| `platforms` | string[] | yes | List of test platforms used |
| `screenshot_count` | number | yes | Total screenshots captured |
| `screenshots[].test` | string | yes | Test function name |
| `screenshots[].file` | string | yes | Test file path with function |
| `screenshots[].result` | enum | yes | `"PASSED"` or `"FAILED"` |
| `screenshots[].verdict_source` | enum | yes | `"screenshot"` (UI tests — authoritative) or `"exit_code"` (non-UI tests) |
| `screenshots[].screenshot` | string\|null | yes | Relative path to PNG file (null for non-UI tests without capture-proof) |
| `screenshots[].platform` | string | yes | Platform that captured this |
| `screenshots[].timestamp` | string | yes | ISO-8601 capture time |
| `screenshots[].iteration` | number\|null | yes | Fix-loop iteration (null if not from fix-loop) |
| `screenshots[].visual_expectation` | string\|null | yes | Text hint for AI verification (from visual-tests.yml or null) |

#### Visual Review Schema

Written by `/auto-verify` Step 2.5. This is the **single source of truth** for
visual review results — stored at `test-evidence/{run_id}/visual-review.json`.
A summary is also embedded in `test-results/auto-verify.json` via the
`visual_review` field, but the file is authoritative.

```json
{
  "skill": "visual-proof-review",
  "run_id": "2026-03-17T14-30-12Z_abc1234",
  "timestamp": "2026-03-17T14:31:00Z",
  "screenshots_reviewed": 50,
  "screenshots_total": 50,
  "confirmed_passes": 43,
  "confirmed_failures": 5,
  "overrides": [
    {
      "test": "test_dashboard_loads",
      "original_result": "PASSED",
      "verdict_source": "screenshot",
      "visual_verdict": "FAILED",
      "reason": "Empty table — no data rows visible",
      "screenshot": "screenshots/test_dashboard_loads.pass.png"
    }
  ],
  "flags": [
    {
      "test": "test_login_timeout",
      "original_result": "FAILED",
      "verdict_source": "exit_code",
      "visual_observation": "Screenshot shows successful login — possible flaky",
      "screenshot": "screenshots/test_login_timeout.fail.png"
    }
  ],
  "result": "PASSED|FAILED"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `result` | enum | `"PASSED"` (zero overrides) or `"FAILED"` (any override exists) |
| `overrides` | array | Tests that passed by exit code but failed visually |
| `flags` | array | Tests that failed by exit code but looked correct visually |
| `screenshots_reviewed` | number | How many screenshots were analyzed |

`/post-fix-pipeline` reads `test-evidence/{run_id}/visual-review.json` directly
and blocks commit if any overrides exist.

#### UI Test Classification

The tester-agent auto-detects UI tests by scanning imports. A test is classified
as UI (requiring screenshot-as-verdict) if it imports ANY of these frameworks:

| Import Pattern | Framework | Platform |
|---------------|-----------|----------|
| `playwright` / `@playwright/test` | Playwright | Web |
| `selenium` / `webdriver` | Selenium | Web |
| `cypress` | Cypress | Web |
| `detox` | Detox | React Native |
| `maestro` | Maestro | Mobile |
| `androidx.test.espresso` | Espresso | Android |
| `androidx.compose.ui.test` | Compose Test | Android |
| `flutter_test` / `integration_test` | Flutter Test | Flutter |
| `puppeteer` | Puppeteer | Web |
| `webdriverio` / `wdio` | WebdriverIO | Web |

**Override:** If `visual-tests.yml` exists in the project root, its
`ui_test_patterns.include` / `exclude` globs override import scanning.

**Verdict authority:**
- UI tests (`verdict_source: "screenshot"`): screenshot verification is the
  authoritative pass/fail signal. Exit code is logged but not authoritative.
- Non-UI tests (`verdict_source: "exit_code"`): exit code is authoritative.
  Screenshots are supplementary evidence only (when `--capture-proof` enabled).

#### Integration with Stage Gate Aggregator

The aggregator reads `test-results/*.json` for pipeline verdicts. It does NOT
read `test-evidence/` directly. The visual review summary is embedded in
`test-results/auto-verify.json` via the `visual_review` field — this keeps
the aggregation contract unchanged (one directory, one glob pattern). The
full visual-review.json in `test-evidence/` is the detailed source of truth
for debugging and audit.

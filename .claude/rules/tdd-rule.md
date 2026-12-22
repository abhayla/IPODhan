---
description: "Test-first rule: write the test from the requirement, see it fail, then write the code."
paths: ["scraper/src/**", "scraper/scripts/**", "packages/shared/src/**", "web/app/**", "web/components/**", "web/lib/**", "scripts/**/*.mjs", "**/test_*", "**/tests/**", "**/*.test.*", "**/*.spec.*"]
---

# Test-first (owner, 2026-12-23: every task)

For every behaviour change, feature or bug fix:

1. **Red.** Before the code, write the test from the requirement (for a fix: reproduce the bug). Run it and see it
   fail for the right reason, not a syntax or setup error.
2. **Green.** Write the smallest code that passes it. Then refactor with tests green.
3. **Real function, real data.** Call the live-path function with a real capture (document page, exchange
   response) that carries provenance. Never mock the function under test. A reader or check also gets wrong-value
   cases (wrong unit, neighbouring row or year, blank, unreadable) that must yield no value.
4. **Show it.** The PR body says which test failed before and why.

Already-written code with no test: add the test and show it fails with the change removed.

**Exempt:** docs, comments, pure configuration, generated files, throwaway spikes, and pure styling (check it against
the mockup sizes instead).

**Gate** (`pr-gate.yml` job `test-first`; locally `npm run test:first` on a clean tree): the changed unit tests must
pass with the change and fail with the product files put back to the base. It names each file that stayed green; a
new test file must fail without the change (passing, hanging or crashing does not count). If the PR adds files and also edits existing code, a test must still fail with
only those edits undone (a missing new module proves nothing about them). Known limits the review must catch: a new module
that imports a new export of an edited file, and a renamed file with a behaviour edit, can be red for the missing
symbol alone. It runs no database or browser tests, so a
change covered only by those, or an exempt one, needs a PR body line `Test-first exempt: <reason>`. The gate cannot
tell which was written first; the review checks that the failing test is the right one.

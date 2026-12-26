# Nightly IPO page check

Workflow `page-completeness.yml`, 00:30 IST, read-only, no tokens. It reads every current IPO page (open, upcoming,
closed or listed in the last 30 days) and writes the artifact `page-night-prod`: `result.md` (for people),
`result.json` (for the 07:30 IST routine) and `page-completeness.json` (the baseline for the next night).
The routine reads the `RESULT_JSON` line in the job log, because a cloud session cannot download artifacts.

- A field is **shown**, **blank with a proven reason**, **blank without one**, or **not measurable**.
- `newRows` holds only blanks and wrong or disputed values the night before did not have, one per field and cause, with a stable id. The 07:30
  routine writes a tracker row for an id that does not exist, unassigned, and updates the count on one that is open.
- A shown value is not a right value. `scripts/audit-release-values.mjs` compares some against the exchange and the
  filing; only its `matches` are confirmed, `wrong` and `disputed` are listed, and without its result values read
  **not checked** and the run is red.
- "Built but not live" is PRs on `main` after the production sha, and switch differences from the latest production
  release pre-flight log. Release rows are on the tracker, which the workflow cannot read.
- A row's `count` and `allIpos` are everything failing tonight; `newIpos` are tonight's. A night that did not read every
  page is never the next baseline. Above 30% of IPOs without a readable offer document, values read **not checked**.
- **Page rules** (`scripts/lib/page-rules.mjs`) look for kinds of wrong value already seen: floor price, peer names,
  anchor amount and investor names, face value, cash flow, officer name, RHP date, net asset value after a bonus, firm
  names, market cap, registrar contact, part-year columns. Each says `wrong`, `cannot tell` or nothing; a `wrong` one
  gets a row `E-npc-value-rule-<rule>-wrong`. They never change a value. They run inside the value comparison, so a
  night without it has no rule reading either.
- `versions` holds the production and staging commit. The workflow cannot read the tracker, so the 07:30 routine
  compares them with `state/current`.
- The run is **red** when it did not read every current page or the value comparison did not finish. A missing run, or a `generatedAt` older than 24 hours,
  is a failure too; `scheduled-staleness.yml` also watches the workflow.

Manual run: Actions, "Page completeness", or locally:
`node scripts/audit-page-completeness.mjs --out tonight && node scripts/page-night-report.mjs --current tonight --out tonight`

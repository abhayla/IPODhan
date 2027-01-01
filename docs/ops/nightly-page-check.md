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
- **Offer documents that do not download** (BSE's listing host from GitHub runners, cut SEBI downloads): job `probe`
  reads every document at its source, job `copies` (read-only, on the server, skipped while a deploy runs) hands over the
  stored copy of each unread one, matched by sha256, and `measure` reads it. A value no source proved on an IPO with a
  document still unread has the reason **document not read**, counted apart from "not proven". The log lines
  `DOCUMENTS_NOT_READ`, `DOCUMENTS_FROM_COPY` and `DOCUMENTS_CHANGED` name each document.
- "Built but not live" is PRs on `main` after the production sha, and switch differences from the latest production
  release pre-flight log. Release rows are on the tracker, which the workflow cannot read.
- A row's `count` and `allIpos` are everything failing tonight; `newIpos` are tonight's. A night that did not read every
  page is never the next baseline. Above 30% of IPOs without a readable offer document, values read **not checked**.
- **Page rules** (`scripts/lib/page-rules.mjs`) look for kinds of wrong value already seen: floor price, peer names,
  anchor amount and investor names, face value, cash flow, officer name, RHP date, net asset value after a bonus, firm
  names, market cap, registrar contact, part-year columns. Each says `wrong`, `cannot tell` or nothing; a `wrong` one
  gets a row `E-npc-value-rule-<rule>-wrong`. A rule that throws is reported as `rule failed to run`, gets a row
  `…-failed`, is never counted as passed, and does not stop the run. They never change a value. They run inside the value comparison, so a
  night without it has no rule reading either.
- `versions` holds the production and staging commit. The workflow cannot read the tracker, so the 07:30 routine
  compares them with `state/current`.
- The run is **red** when it did not read every current page, the value comparison did not finish, or a value has newly gone blank (below). A missing run, or a `generatedAt` older than 24 hours,
  is a failure too; `scheduled-staleness.yml` also watches the workflow.

Manual run: Actions, "Page completeness", or locally:
`node scripts/audit-page-completeness.mjs --out tonight && node scripts/page-night-report.mjs --current tonight --out tonight`

## Opening-day adverts (requirement 12.7)

Job `adverts` runs `scripts/ops/opening-day-check.py` for every IPO whose bidding opens today or in the next two days:
the live page against its price band advert, read by script (OCR for a scanned one). The job log and `result.md` show
each field as OK, DIFFERS, BLANK or NOT CHECKED. A DIFFERS or BLANK is a row `E-npc-advert-<field>-differs|blank` in
`newRows`; an advert that could not be read is `E-npc-advert-unread` and makes the run red. No IPO opening is a pass.
Read the advert before correcting anything: OCR can drop digits.

## Gone blank (requirement 14.9)

Every value shown at the last nightly reading is looked for again, table cells one by one, on every IPO page the
night reads (open, upcoming, closed or listed in the last 30 days). One now blank is listed with the value it had, the night it was first missed and its
cause (the recorded reason or the page's own words; else "no reason recorded"), and stays listed until it is back or
the night no longer reads that page (an IPO that leaves the list while still current, by the dates on its last
reading, is named as missing). Dates are IST. A page not read, a page with no last reading and a night with no earlier result are named
as **not compared**, never as nothing lost. The job log line is `GONE_BLANK_JSON`; the table is in the run summary. A
changed value is not listed, nor is the "Recently listed in" table (its rows roll over) or a reservation limit
replaced by the printed split. The comparison inside a release is separate.

**Who reads it.** A new loss is added to `result.json` (`newRows` id `E-npc-gone-blank-<slug>-<yyyymmdd>`, one per IPO and day, and
`problems`), so the 07:30 IST routine writes its tracker row and reports the run, which is red. A scheduled night marks
it reported; the next night does not raise it again. Not raised: a value the page withholds as "Not announced yet",
"Not applicable to this IPO" or "The offer document's own figures do not agree" (listed in the table only). To prove the
alert, start the workflow by hand with `plant_loss`: the row is marked TEST and the run is never the next baseline.

## Full page score (row E-page-score-fix)

The 61 fields above say shown or blank. The full score counts every printed value once, table cells one by one, and
checks it where a source allows:

```
node scripts/audit-page-completeness.mjs --out tonight --save /tmp/pages
python3 scripts/page_score.py --pages /tmp/pages --checker tonight/page-completeness.json --out tonight \
  [--values tonight/values/release-values.json] [--api tonight/values/staging.json] \
  [--filings <folder of slug.txt.gz>] [--anchors <folder of slug.anchor.txt>] [--bhav /tmp/bhav] [--previous <dir>/page-score.json]
```

- **The headline is proven values (D165)**, printed first for Mainboard, NSE SME and BSE SME: count, printed values,
  share and change since the last run. Proven = the offer document (its printed row and column), NSE or BSE, or our own
  calculation from proven inputs. Filled fields come second.
- Not proven, each in its own column: agrees with Chittorgarh only; matches a fixed regulatory limit (bid limits, not
  read per IPO); "our reading only" (agrees with our own API, or a calculation on an unproven input); not compared.
  The release check's price/EPS arithmetic is not proof, because its inputs are not checked.
- `page-unproven.csv` groups every unproven value by field and cause, with counts by type and one example.
- The change column needs `--previous <last page-score.json>`; it reads n/a when the last run counted another way.
- `page-score.json` keeps every printed value (`values`: IPO, cell, column, shown). The report, also printed in the job
  log, names each value proven the night before and not now: changed, lost its proof, or the IPO left the list; for each
  type, lost minus gained is the fall. A night whose earlier result has no `values` reads **not comparable**.
- Other columns: wrong; differs; blank with a proven reason, blank without one, not shown (Chittorgarh prints it, we have no cell).
- A value is never **wrong** only because Chittorgarh differs; that is **differs**. A number merely printed somewhere
  in the offer document is **not compared**.
- The field list is `scripts/data/page-fields.csv`. A cell type that is not listed is named in the report, never dropped.
- "Not shown" includes every row of a table we lack (a long list of selling shareholders weighs heavily).
- `--save` keeps Chittorgarh page text: use a folder outside `--out`, so a workflow never uploads it.

Second table (differences settled, by type):
`python3 scripts/page_score_differs.py --out tonight [--verdicts <settled.csv>]`. A settled verdict holds only while
the page value and the other value are both unchanged; a new difference reads undecided until someone reads it.

Proofs (`scripts/lib/page_proofs.py`) apply to every value, including one Chittorgarh agrees with. A document proves a value only
by its printed row and column (or label), with the page number; `page-proofs.json` records each one. A number that
merely appears in a document proves nothing. Exchange proofs need `--bhav` and cover price, day change, day range,
volume, since-listing range and listing day. Subscription figures are not proven (no reachable exchange file).
The nightly workflow runs this after the 61-field count and adds the tables to the run summary. It has no anchor
lists, so anchor share counts are not proven at night.

Proof rules (METHOD 3): a document or exchange proof is read before a Chittorgarh difference, and a proof that differs
is listed even when Chittorgarh agrees. The designated exchange is proven only by the clause that names it; a name list
only when every whole name is beside its label; "first session" only when an earlier daily file was read and the printed
date is that day. A proof in several joined documents names the document and its own page. `page-differs.json` keeps a
fingerprint of the other site's value, not the value (`--keep-other` only for a local run that is not uploaded).

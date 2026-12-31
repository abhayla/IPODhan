# Document reader accuracy test set (write path W11, D32, D33)

Real public IPO documents, the correct answers read from the documents themselves, and a runner that scores the
CURRENT reader (`scraper/scripts/extract_filing.py`) per field. A reader change that lowers any field fails CI
(`.github/workflows/doc-reader-accuracy.yml`).

| File | What it is |
|---|---|
| `manifest.json` | One entry per document: public URL, sha256 of the PDF (of the zip member when `zipMember` is set), pages, `scanned` (8 or more pages with no text layer). PDFs are never committed. |
| `answers/<id>.json` | Expected answers: per field `status` (STATED or NOT_PRINTED), `value`, 1-based PDF `page`, verbatim `quote`. `leftOut` lists what was unclear and is NOT scored. `awaitingHumanSpotCheck: true` until a person has checked the file. |
| `baseline.json` | Today's per-field score. The gate: no field's correct count may fall, no field's wrong count may rise. |
| `run-doc-readers.mjs` | Runner: `node run-doc-readers.mjs [--ids a,b] [--jobs 3] [--check] [--update-baseline] [--out report.json]`. |
| `add-document.mjs` | Adds a document to the manifest (use it for every real reading mistake found on the site). |
| `evidence_pack.py`, `verify-answers.mjs` | Authoring helpers: pages likely to hold the answers; verifier that keeps only answers whose quote is verbatim on the stated page and contains the value (anything else goes to `leftOut`). |

## Shareholding and peer tables
`score_tables.py` scores the two table readers cell by cell against `table-answers/`; `scraper/scripts/table-gate.mjs` fails CI on any
wrong cell, on a table reading less than `table-baseline.json`, and on a document nobody scored. It prints whether the
shareholding table meets the 90% bar for `ENABLE_SHAREHOLDING_BLOCK` (reported, not a failure). A change that raises a
read rate refreshes the baseline in the same PR (`node ../../scripts/table-gate.mjs --update-baseline <dir>`).

## The other readers (requirement 13.11)
`run-other-readers.mjs` tries every other reader of a document on the same set and fails when anything read correctly in
`other-baseline.json` is no longer read so, a value is newly wrong, or a reader fails.

| Reader | Tried on | Right answer |
|---|---|---|
| `extract_financials_pdf.py` | documents with yearly figures in `answers/` | those yearly figures |
| `read_corrigendum_pages.py` | every answered document | each answer's quote is on the page it names |
| `read_cover_ocr.py`, `src/services/pdf-cover-text.ts` | documents whose cover prints the CIN | that CIN |
| `scripts/anchor_report_text.py` + `src/scrapers/anchor-report-parser.ts` | `anchor-letters.json` | the letter's printed totals |
| `src/services/bse-circular-step.ts` | `notices.json` | the status the circular states |

No test document yet: `kpi_unconfirmed.py` (no ratio, net asset value or reserves answers). `ocr_pages.py` runs inside the
readers above. A reader change that reads more refreshes the file: `node run-other-readers.mjs --update-baseline`
(or take the lines from the run's `doc-other-report` artifact).

## Adding a case
1. `node add-document.mjs --id <slug>-<type> --docType RHP --segment SME --slug <ipo-slug> --company "<name>" --url <public url> [--zipMember file.pdf]`
2. `python3 evidence_pack.py <cached pdf> pack.txt`, read the pages, write raw answers (value, page, verbatim quote) as `{fields, leftOut}`.
3. `node verify-answers.mjs <rawDir> --write`, then `node run-doc-readers.mjs --update-baseline` in the PR that adds the case.
Never write an answer you cannot quote. Never use the reader's own output as the answer.

## Scoring
CORRECT, WRONG (a different value), MISSED (a stated value the reader did not give), FALSE_POSITIVE (a value where the document prints none).
A document the reader cannot process counts every expected field as MISSED, so it never looks like a pass.
A document that cannot be downloaded is not scored: the run prints `DOWNLOAD FAIL`, gives no verdict and exits 2.

## In CI
One job fills a cache of the documents (files named by sha256), six jobs read one share each, and the job
`Reader accuracy vs baseline` combines them. A push to `main` only refreshes the cache that all PRs restore. A draft PR skips the reader shards; they run when it is marked ready for review, and "Review lines" waits for them. To read a draft branch earlier, start the workflow by hand on it.
Run the workflow by hand with `offline: true` to prove it passes without downloads.
Amount fields are scored in rupees million. Lists (lead managers) are compared as sets of names: a dropped name is WRONG.

## Not in the set yet (hosts blocked in the build session, add when reachable)
Mainboard price-band adverts (`listing.bseindia.com` resets the connection from the build session).
NSE-hosted documents (`nsearchives.nseindia.com`) answer and are in the set.

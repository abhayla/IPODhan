# Answer set for the period-figures reader (`scripts/kpi_table.py`)

`answers/<docId>.json`: 24 offer documents (5 of them scanned SME RHPs), 591 printed cells
(ratios and balance sheet figures per period, money in crore). Each was read twice independently by
an AI reader and differences were settled on the page. No person has checked them yet
(`awaitingHumanSpotCheck`). `leftOut` lists what was deliberately not asked.

Score: put each document's page text at `<dir>/<docId>.json` as `{"pages": [[index, text], ...]}`
(pdfplumber `extract_text`, OCR for scanned pages), then

    python3 tests/doc-readers/period-figures/score.py <dir> [-v]

Verdicts per cell: CORRECT, WRONG (a different value), MISSED (blank), EXTRA (read but not in the
answers). WRONG and EXTRA must be 0.

Read rate on 23 Dec 2026: 302 of 591, 0 wrong, 0 extra. Ten further documents outside the set gave
111 values, each checked against its cited page by an AI reader, with no wrong value.

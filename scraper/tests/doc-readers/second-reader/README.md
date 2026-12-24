# Claude as a second reader of period figures (test only, 24 Dec 2026, row E-DOC-second-reader-test)

Not wired to anything. Nothing here runs in CI or writes to any database.

Steps: download the 9 held-back documents (paths in `list.txt`), extract text and words per page to `cache/<docId>.pkl`,
`base.py` (what the rule reader reads), `select_pages.py` + `pack.py` (page packets, chosen from the document alone),
one fresh subagent per packet with `INSTRUCTIONS.md`, then `sc.py` (quote check by code and scoring).
The scripts were run from `/tmp/sr`. `runs/` holds the model outputs and the page text each quote was checked against;
`results.txt` is the scorer output.

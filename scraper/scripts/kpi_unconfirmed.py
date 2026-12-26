"""Figures the filing prints, for a second check elsewhere (the Chittorgarh filing gate).

Those printed once are unconfirmed: the period-figure reader refuses them, and nothing may store or show one on
its own. Those it proves are listed too.

    python3 kpi_unconfirmed.py < pages.json    # {"pages": [{"i": 0, "text": "...", "words": [...]}]}

Exit 75: another extractor holds the box lock (box_lock.py).

`words` is optional; without it only the line-text reader runs. Money is in crore, ratios as printed.
"""
import json
import os
import re
import sys

import box_lock  # noqa: E402 - light, safe to import first (W-178c)
import kpi_confirm
import kpi_table as K
import kpi_table_layout as L
from other_company_tables import without_other_companies

UNITS = {"roe": "percent", "ronw": "percent", "roce": "percent", "nav": "rupees", "reserves": "crore"}


# One cell of a row: a figure or a printed blank. A bare year is a heading, and "(7)" a footnote, not a cell.
_CELL = re.compile(r"(?!(?:19|20)\d\d$)(?!\(\d{1,2}\)[*#^]*$)\(?-?[\d,]*\d(?:\.\d+)?\)?[%*#^]*$|[-–—]+$|N\.?A\.?$|Nil$", re.I)


def _cells(line):
    """(cells at the end of the line, tokens on it)."""
    tokens = line.split()
    n = 0
    while n < len(tokens) and _CELL.match(tokens[-1 - n]):
        n += 1
    return n, len(tokens)


def _short_row(text, quote):
    """True when the row has fewer cells than it should. A row that lost a cell (wrapped to the next line, or
    left out) takes the columns one to the left, whatever the heading calls the missing one."""
    lines = [x.strip() for x in text.split("\n") if x.strip()]
    quote = quote.strip()
    at = next((i for i, x in enumerate(lines) if quote and quote in x), None)
    if at is None:  # a label on its own line, joined to its figures by the reader
        at = next((i + 1 for i, x in enumerate(lines[:-1]) if quote and quote in "%s %s" % (x, lines[i + 1])), None)
    if at is None:
        return True
    width = _cells(lines[at])[0]
    # One figure, or a row that names its own period: no year heading it could slide along.
    if width < 2 or re.match(r"(?:March\b|Fiscal\b|FY|As (?:at|on)\b)", lines[at]):
        return False
    if at + 1 < len(lines):
        n, total = _cells(lines[at + 1])
        if n == total and re.search(r"[.,%]", lines[at + 1]):
            return True
    return any(_cells(x)[0] in (width + 1, width + 2) and re.search(r"\d[.,%]", x)
               for x in lines[max(0, at - 8):at + 5])


def records(pages):
    """[{field, period_end, basis, value, unit, page, row}], one per figure the filing gives without dispute."""
    texts = [(p["i"], p["text"]) for p in pages]
    own = without_other_companies(texts)
    emptied = {i for (i, a), (_, b) in zip(texts, own) if a != b}
    words = {p["i"]: p.get("words") or [] for p in pages if p["i"] not in emptied}
    pages = [L.clean_page({"i": i, "text": t, "words": words.get(i, [])}) for i, t in own]
    rows, refused = L.period_rows(pages)
    shown = {(metric, r["periodEnd"]) for r in rows for metric in r["cells"]}
    reads = list(L.position_rows(pages)) + list(K._rows([(p["i"], p["text"]) for p in pages]))
    reads = K.prefer_adjusted_nav(kpi_confirm.apply(reads, pages))
    differ = {(f, p) for f, p, _b, why in refused if why == "printed_values_differ"}
    consolidated = {(r[0], r[1]) for r in reads if r[3] == "consolidated"}
    # A figure the reader proves (two places, say the RHP and the prospectus) confirms as well as one place does.
    proven = [{"field": field, "period_end": r["periodEnd"],
               "basis": None if r["isConsolidated"] is None else "consolidated" if r["isConsolidated"] else "standalone",
               "value": r[field], "unit": UNITS[field], "page": r["cells"][field]["page"],
               "row": r["cells"][field]["quote"]} for r in rows for field in r["cells"] if field in UNITS]
    negative = {r[1] for r in reads if r[0] == "nav" and r[2] <= 0}  # returns on negative worth mean nothing
    out = list(proven)
    for field, period, basis, why in refused:
        end = "%04d-%02d-%02d" % period
        # Differing places in either set of accounts, or a standalone figure beside a consolidated one.
        if why != "printed_once" or field not in UNITS or (field, end) in shown or (field, period) in differ \
                or (basis == "standalone" and (field, period) in consolidated):
            continue
        # A read that may only confirm (a statutory ratio note, money outside a statement) is not one.
        hit = next((r for r in reads if r[0] == field and r[1] == period and r[3] in (basis, None) and not r[8]), None)
        if hit and field in K._plausible({field: {"value": hit[2]}}) \
                and not (field in K._RATIO_BOUNDS and period in negative):
            out.append({"field": field, "period_end": end, "basis": basis, "value": round(hit[2], 2),
                        "unit": UNITS[field], "page": hit[4], "row": hit[6]})
    text_of = {p["i"]: p["text"] for p in pages}
    return [r for r in out if not _short_row(text_of.get(r["page"], ""), r["row"])]


def _lock_wait_s():
    # Same env knob and default as extract_filing.py.
    raw = os.environ.get("EXTRACTOR_LOCK_WAIT_S", "")
    return int(raw) if raw.isdigit() else 90


def main():
    if not box_lock.acquire(box_lock.resolve_lock_path(), _lock_wait_s()):
        print("extractor busy: box lock held (W-178c)", file=sys.stderr)
        return 75
    json.dump(records(json.load(sys.stdin)["pages"]), sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())

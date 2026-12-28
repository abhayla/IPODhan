"""The indicative timetable printed in an offer document (RHP / PROSPECTUS).

Reads the basis-of-allotment, refund, share-credit and listing dates from the
"Event / Indicative Date" table. The dates are the document's own statement
only: spec E-1 (1.2.1) keeps a document from writing timetable fields, so the
persister records them on the document's receipt and never stores them as the
IPO's dates.

Fail closed: a block counts only when it holds at least three of the four rows,
every block in the document must agree per row, a printed weekday must match its
date, and the dates read must pass the caller's ordering check.
"""

import re
from datetime import date

FINAL_DOC_TYPES = ("RHP", "PROSPECTUS")

ROWS = (
    ("basis_of_allotment_date", re.compile(r"Finali[sz]ation\s+of\s+(?:the\s+)?Basis\s+of\s+Allotment", re.I)),
    ("refund_date", re.compile(r"Initiation\s+of\s+(?:Allotment\s*/\s*)?Refunds?\b", re.I)),
    ("credit_date", re.compile(r"Credit\s+of\s+(?:the\s+)?Equity\s+Shares\s+to\s+(?:the\s+)?(?:demat|demateriali|depository)", re.I)),
    ("listing_date", re.compile(r"Commencement\s+of\s+trading\s+of\s+(?:the\s+)?Equity\s+Shares", re.I)),
)

MONTHS = ("january", "february", "march", "april", "may", "june", "july",
          "august", "september", "october", "november", "december")
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_MONTH = "(?:%s)" % "|".join(MONTHS)
DATE_RX = re.compile(
    r"(?:\b(?P<weekday>(?:%s))\s*,?\s*)?\b(?P<month>%s)\s*(?P<day>\d{1,2})\s*,?\s*"
    # The label's second line can fall between the day and the year ("December 29, ASBA Account* 2026",
    # Krishna RHP p.523). Accepted only with a weekday, which then proves the year.
    r"(?P<gap>[A-Za-z*()/ ]{0,30}?)\b(?P<year>20\d{2})"
    % ("|".join(WEEKDAYS), _MONTH), re.I)
# The table ends at its first footnote.
BLOCK_END = re.compile(r"^\s*(?:\*|\(1\)|1\.\s|In case|The above timetable|Bid\s+Cum)", re.I)
_BLOCK_LINES = 16
_SEGMENT_CHARS = 260


def _block(lines, start):
    out = [lines[start]]
    for line in lines[start + 1:start + _BLOCK_LINES]:
        if BLOCK_END.match(line):
            break
        out.append(line)
    return re.sub(r"\s+", " ", " ".join(out))


def _iso(match):
    try:
        d = date(int(match.group("year")), MONTHS.index(match.group("month").lower()) + 1,
                 int(match.group("day")))
    except ValueError:
        return None
    weekday = match.group("weekday")
    if match.group("gap").strip() and not weekday:
        return None
    if weekday and WEEKDAYS[d.weekday()] != weekday.lower():
        return None
    return d.isoformat()


def _rows_in(blob):
    found = sorted((m.start(), m.end(), name) for name, rx in ROWS for m in [rx.search(blob)] if m)
    if len(found) < 3:
        return None
    out = {}
    for k, (_start, end, name) in enumerate(found):
        stop = found[k + 1][0] if k + 1 < len(found) else end + _SEGMENT_CHARS
        m = DATE_RX.search(blob, end, stop)
        out[name] = _iso(m) if m else None
    return out


def read(page_texts, doc_type, check_order):
    """-> (dates, pages, why). `dates` holds only the rows read; `why` is set when nothing is."""
    if doc_type not in FINAL_DOC_TYPES:
        return {}, {}, "not_a_final_offer_document"
    pages = list(page_texts)
    seen, where = {}, {}
    for n, (idx, text) in enumerate(pages):
        lines = (text or "").split("\n")
        tail = (pages[n + 1][1] or "").split("\n")[:_BLOCK_LINES] if n + 1 < len(pages) else []
        for k, line in enumerate(lines):
            if not ROWS[0][1].search(line):
                continue
            rows = _rows_in(_block(lines + tail, k))
            for name, iso in (rows or {}).items():
                if iso:
                    seen.setdefault(name, set()).add(iso)
                    where.setdefault(name, idx)
    if not seen:
        return {}, {}, "timetable_not_found"
    dates = {name: next(iter(v)) for name, v in seen.items() if len(v) == 1}
    if not dates:
        return {}, {}, "timetable_blocks_disagree"
    if len(dates) > 1 and not check_order(dates)[0]:
        return {}, {}, "timetable_out_of_order"
    return dates, {name: where[name] for name in dates}, None

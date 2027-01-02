#!/usr/bin/env python3
"""
C3b Stage E — deterministic RHP/Prospectus financial extractor (NO LLM).

Reads a stored RHP/Prospectus PDF (path or URL) and emits JSON ONLY — it never
touches the database. The Node consumer (backfill-financials-pdf.ts) reads the
JSON and persists via data-persister (the write-path SSOT is unchanged).

Approach (free, deterministic, pdfplumber):
  1. Find the "Restated ... Statement of Profit and Loss" page via text search.
  2. Read the unit ("in Lakhs" / "in Crores" / "in Millions") from that section.
  3. Parse the period header: collect the "March 31, YYYY" annual column years
     (descending). A leading interim stub column (e.g. "December 31, YYYY") is
     detected as (money-columns - annual-columns) and skipped — never mislabelled.
  4. For each metric row (revenue from operations / total income / profit for the
     year / basic EPS) take the trailing MONEY numbers (those with 2 decimals, so
     a stray annexure-ref integer is ignored) and align them to the columns.
  5. EBITDA + Net Worth are searched across the whole document (they sit in other
     annexures) and aligned to the same column structure.

Honesty: a value is emitted ONLY when columns map confidently. Ambiguous headers
yield nothing for that metric — never a guessed year. Output is raw published
numbers in the document's unit; the Node consumer normalises to ₹ crore.

Usage:
  PYTHONIOENCODING=utf-8 python extract_financials_pdf.py <path-or-url> [--keep]
Outputs a single JSON object on stdout.
"""
import sys
import os
import re
import json
import tempfile
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from json_safe import strip_nul_bytes  # noqa: E402
from other_company_tables import without_other_companies  # noqa: E402
from pdf_text import without_padding_spaces  # noqa: E402

# A money token: optional sign/paren, digit run with thousands commas, optional
# decimals. Unlike the old 2-decimals-only form, this also matches whole-number
# money (mainboard RHPs report "in millions" with NO decimals, e.g. "17,538").
# The Note-No. column and stray label digits are removed downstream by taking the
# TRAILING N tokens (N = column count), so a permissive token regex is safe here.
MONEY = re.compile(r"\(?-?\d[\d,]*(?:\.\d+)?\)?")
# Annual column years — both "March 31, 2024" (SME) and "31 March 2024" (mainboard).
# "31st March 2026" is the same column as "31 March 2026" (Augmont p83: without the
# ordinal the real summary was not a candidate and a subsidiary annexure was read).
MARCH = re.compile(r"(?:March\s+31(?:st)?,?\s*|31(?:st)?\s+March,?\s+)(20\d{2})", re.I)
# Interim (nine-month / stub) column period-ends — used to count leading interim
# columns so they are read and then DROPPED (we only keep annual fiscal years).
# The year is captured (optionally) so _count_interim_columns can dedupe
# multiple mentions of the SAME interim column by year, rather than by raw
# text — a header can legitimately name "December 31" once in the actual
# column header and once more in unrelated prose without that being two
# interim columns.
DEC_INTERIM = re.compile(r"(?:December\s+31,?\s*|31\s+December\s+)(20\d{2})?", re.I)


# A period that ends in any month but March is not a fiscal year (Oneindig p46 heads
# its stub column "January 31, 2026", which MARCH_LOOSE read as FY2026).
_OTHER_MONTHS = r"(?:January|February|April|May|June|July|August|September|October|November)"
OTHER_STUB = re.compile(
    r"(?:%s\s+\d{1,2}(?:st|nd|rd|th)?,?|\b\d{1,2}(?:st|nd|rd|th)?\s+%s,?)\s*(20\d{2})?"
    % (_OTHER_MONTHS, _OTHER_MONTHS), re.I)


def _count_interim_columns(header, window=""):
    """How many leading interim (nine-month / stub) columns a header names.

    W-128: dedupes by the captured YEAR when one is present — a header can
    mention "December 31" once as the real (possibly wrapped-onto-the-next-
    line) column header and once more in unrelated prose; both may match, but
    they are the same one interim column. When a mention has no year on its
    own line, the immediately following line is checked for a bare "YYYY"
    (the common wrapped-header layout); only if that also fails is it counted
    as a yearless "bare" mention. Bare mentions cap at a single interim column
    (ambiguous without a year to distinguish them) unless a dated mention
    already established at least one — in which case the year-based count
    wins outright, since it is the more reliable signal.
    """
    lines = header.split("\n")
    years = set()
    bare = 0
    bare_year_rx = re.compile(r"^\s*(20\d{2})\s*$")
    for i, ln in enumerate(lines):
        for m in DEC_INTERIM.finditer(ln):
            if m.group(1):
                years.add(m.group(1))
                continue
            nxt = bare_year_rx.match(lines[i + 1]) if i + 1 < len(lines) else None
            if nxt:
                years.add(nxt.group(1))
            else:
                bare += 1
    # Non-December stubs are read only from the column header block itself: prose
    # higher up the page often names such a date without it being a column.
    for m in OTHER_STUB.finditer(window):
        if m.group(1):
            years.add("other-" + m.group(1))
        else:
            bare += 1
    if years:
        return len(years)
    return 1 if bare else 0
# Continuation form of a wrapped "March 31, YYYY" header cell — only consulted
# when a full MARCH anchor already matched on the same header (see _parse_pnl_page).
MARCH_LOOSE = re.compile(r"(?<!\d)31,\s*(20\d{2})")

# W-128: SME RHP KPI/summary tables head their columns "FY 2025-26 FY 2024-25
# FY 2023-24" (or "FY2025-26" / "FY 25-26" / bare "2025-26") instead of the
# mainboard "March 31, YYYY" form. A range header names the fiscal year by its
# START; the calendar year it belongs to is the one it ENDS in
# (FY 2025-26 -> 2026).
FY_RANGE = re.compile(r"(?:FY|Fiscal)\s*[:\-]?\s*(\d{2,4})\s*[-/]\s*(\d{2})\b", re.I)
# Bare "2025-26" with no FY/Fiscal prefix — the 4-digit start guards against a
# bare page-range footnote ("8-10") ever being mistaken for a fiscal year.
BARE_YEAR_RANGE = re.compile(r"(?<![\d/-])(20\d{2})\s*-\s*(\d{2})(?!\d)")
# "FY 2026" / "Fiscal 2026" — already the fiscal year's own end-year. The
# negative lookahead keeps this from also firing on the START year of a range
# ("FY 2025-26" must be read as ONE end-year 2026 via FY_RANGE, not additionally
# as a bare "FY 2025").
FY_SINGLE = re.compile(r"(?:FY|Fiscal)\s+(20\d{2})\b(?!\s*[-/]\s*\d{2}\b)", re.I)


def _fy_end_year(start_str, end_str):
    """Map a "start-end" fiscal-year range to the calendar year it ENDS in.

    "2025-26" -> 2026, "FY 25-26" -> 2026 (same math once the 2-digit start is
    given the 2000s century). A same-century rollover ("99-00") is handled by
    bumping the century when the 2-digit end is numerically before the start.
    """
    start_str = start_str.strip()
    start = int(start_str) if len(start_str) == 4 else 2000 + int(start_str)
    century = start - (start % 100)
    end = century + int(end_str)
    if end < start:
        end += 100
    return end


def _year_header_years(header):
    """All fiscal-year end-years named in a header block, in encounter order
    (the caller sorts descending). Accepts, in any mixture within the same
    header: "March 31, YYYY" / "31 March YYYY" (incl. the wrapped-continuation
    form once a full anchor is present), "FY YYYY-YY" / "FYYYYY-YY" /
    "FY YY-YY" / bare "YYYY-YY" range forms, and "FY YYYY" / "Fiscal YYYY".
    Never guesses: a header matching none of these forms yields [].
    """
    header = OTHER_STUB.sub(" ", header)
    years = []

    def add(y):
        if y not in years:
            years.append(y)

    for y in MARCH.findall(header):
        add(int(y))
    if years:
        for y in MARCH_LOOSE.findall(header):
            add(int(y))
    for start_s, end_s in FY_RANGE.findall(header):
        add(_fy_end_year(start_s, end_s))
    for start_s, end_s in BARE_YEAR_RANGE.findall(header):
        add(_fy_end_year(start_s, end_s))
    for y in FY_SINGLE.findall(header):
        add(int(y))
    return years


# Metric label -> output key. Order matters (first match wins per line).
# `profit` matches loss-makers too — a loss-making issuer's bottom line reads
# "Loss for the year" / "(Loss)/profit for the period"; the sign is recovered by
# the accounting-negative (parenthesised) parsing in money_values (issue #67).
# W-128: SME KPI tables label the row bare "PAT" (no "profit"/"after tax" text)
# — `(?!\s*Margin)` keeps a "PAT Margin(...)" row from being read as the PAT
# amount even if it happened to precede the real row.
PNL_METRICS = [
    (re.compile(r"revenue\s+from\s+operations", re.I), "revenue"),
    (re.compile(r"total\s+income(?!\s*[-–]?\s*tax)", re.I), "totalIncome"),
    (re.compile(r"\bPAT\b(?!\s*Margin)|(profit|loss)[\s/()]*(for\s+the\s+(period|year)|after\s+tax)", re.I),
     "profit"),
    # EPS: either the explicit "Basic EPS / Basic earnings per share" label, OR a
    # line that is just "(1) Basic ..." under a "loss/earnings per equity share"
    # section header (the mainboard layout — Ather). align() filters false
    # positives: a prose "basic" line lacks the trailing money columns.
    # The list marker before "Basic" varies: "(1)", "(A)", "a.", "(i)", "-". Oswal
    # Cables DRHP p285 prints EPS as "(A) Basic" and the SHARE COUNT as "(1) Basic";
    # see _share_count_lines for the rows that are never EPS.
    (re.compile(r"basic\s+(eps|earnings\s+per|loss\s+per)"
                r"|^\s*(?:[-\u2013\u2022]\s*|\(?\s*(?:[1a]|i)\s*[).]\s*)?basic\b", re.I), "eps"),
]
OTHER_METRICS = [
    (re.compile(r"^\s*EBITDA\b(?!\s*Margin)", re.I), "ebitda"),
    # W-128 round 3: NOT anchored to line-start — issue #67's real row reads
    # "Total equity / Net worth 4,083.20 8,932.55 6,544.10" (label mid-line).
    # The line-start anchor tried in round 2 excluded that legitimate row along
    # with the prose false-positive it was meant to stop; _is_clean_data_row
    # below is the real discriminator (label followed only by data, not words).
    # Item 46 round 2: "Return on Net Worth (in %)(2) 9.33* 9.25* 33.21 45.14
    # 37.60" (NSE RHP p401) is a clean-looking row of PERCENTAGES and was read
    # as net worth in Rs million. A return/ratio/percent row is never the
    # amount, whatever its shape.
    # Review round 1 (MAJOR 2): "Debt to Net worth 0.45", "Net debt / net worth
    # (times)", "Net worth per equity share" are ratios or per-share figures,
    # not the amount. Only the amount label is net worth: any return / ratio /
    # times / per-share / debt / percent shape on the line is refused.
    (re.compile(r"^(?!.*(?:\breturn\b|\bRoNW\b|%|\bratio\b|\btimes\b|\bper\b|"
                r"\bdebt\b|\bto\s+net\s*worth\b|\bcapital\s+employed\b|\bopening\b|\baverage\b|\btangible\b|\badjusted\b|\baccruals?\b|net\s*worth\s*\+|\+\s*(?:total\s+)?net\s*worth)).*?net\s*worth", re.I), "netWorth"),
]

# ---------------------------------------------------------------- item 8b ---
# The three balance-sheet lines the ratios are built from. These are NOT in
# OTHER_METRICS, and that is the whole point.
#
# OTHER_METRICS is searched DOC-WIDE: first matching row anywhere wins. That is
# safe for EBITDA and net worth, which appear once in a form worth reading. It
# is NOT safe for these three, and mutation testing is what proved it rather
# than argument:
#
#   page 73  "(a) Inventories 5,718.18 6,915.69 5,285.85"   <- the stock balance
#   page 75  "Inventories 1,197.51 (1,629.84) 14.84"        <- the CASH-FLOW movement
#
# Both start the line. Both are clean data rows. Both are plausible. An
# anchored pattern does not separate them - I wrote one, believed it, and then
# loosening it to a bare mid-line search changed no result at all, because the
# balance sheet simply happened to come first in the page order. Feed the pages
# in the other order and the wrong row is taken.
#
# So these are read from the LOCATED STATEMENT, not from wherever the label
# appears first - the same shape as the peer-table reader: find the section in
# the cheap text layer, then read the rows out of it.
#
# Labels were read off a real statement, not recalled. The same table writes
# "Total OF current assets" four lines above "Total current liabilities"; a
# pattern for "total current assets" finds NOTHING in that 529-page document.
BALANCE_SHEET_METRICS = [
    (re.compile(r"^\s*total\s+(?:of\s+)?current\s+assets\b", re.I), "currentAssets"),
    (re.compile(r"^\s*total\s+(?:of\s+)?current\s+liabilit(?:y|ies)\b", re.I), "currentLiabilities"),
    # Line-anchored and allowing the statement's own item marker, "(a)
    # Inventories". To be honest about what this anchor does and does not do:
    # it is NOT what keeps the cash-flow row out. That row is ALSO
    # line-anchored ("Inventories 1,197.51 ..."), so loosening this pattern to
    # a bare mid-line search changes no result. The page scoping above is the
    # protection; this is just tidiness. Said plainly because a comment
    # claiming a guard that is not there is worse than no comment.
    (re.compile(r"^\s*(?:\(?[a-z]\)?\s*)?inventories\b", re.I), "inventories"),
]

# The heading of the restated balance sheet. Wording varies (SUMMARY OF
# RESTATED CONSOLIDATED STATEMENT OF ASSETS AND LIABILITIES / RESTATED
# STANDALONE STATEMENT OF ASSETS AND LIABILITIES / ... BALANCE SHEET), so the
# heading alone is not trusted.
_BALANCE_SHEET_HEADING = re.compile(
    r"statement\s+of\s+assets\s+and\s+liabilit|balance\s+sheet\b", re.I
)
# ...it must also CARRY the statement's closing identity as a data row. That is
# what separates the statement from the many pages that merely mention it - a
# contents page, a KPI definition, an accounting-policy note. A working-capital
# section also prints "total current assets" and "total current liabilities"
# but never balances, and its liabilities exclude borrowings: on one prospectus
# it yields a current ratio of 128, which is not a real one.
_BALANCE_SHEET_IDENTITY = re.compile(
    r"^\s*total\s+equity\s+and\s+liabilit(?:y|ies)\b[^\d\n]{0,40}[\d,]+\.\d{2}", re.I | re.M
)


def find_balance_sheet_page(page_texts):
    """Return the index of the restated balance sheet, or None.

    Requires BOTH the heading and the closing identity row, because either
    alone is satisfied by pages that are not the statement.
    """
    for index, text in page_texts:
        t = text or ""
        if _BALANCE_SHEET_HEADING.search(t) and _BALANCE_SHEET_IDENTITY.search(t):
            return index
    return None


def _normalize_numbers(line):
    """Repair pdfplumber's number-tokenisation artifacts on a line.

    pdfplumber splits financial-table numbers unpredictably: "( 23)" for (23),
    "4 ,089" for 4,089, "4, 089" for 4,089. Stitch those back so MONEY matches a
    single token. Intra-digit splits without a comma ("2 09" for 209) are NOT
    repaired (ambiguous); they only affect non-target rows.
    """
    # "4 ,089" on a line shows its cells were split, so a lone "7 59.66" beside it is one too
    # (Augmont p82, profit after tax).
    split_cells = bool(re.search(r"\d\s+,\d", line))
    # "IV-21" and "(8-9)" are a note and a formula reference; their "-21" was read as a figure and the row then had too many cells.
    line = re.sub(r"\b[IVX]{1,5}-\d{1,2}\b", " ", line)
    line = re.sub(r"\(\s*\d{1,2}(?:\s*[-+]\s*\d{1,2})+\s*\)", " ", line)   # the row's formula, "(8-9)"
    line = re.sub(r"\(\s+", "(", line)            # "( 23)"  -> "(23)"
    line = re.sub(r"\s+\)", ")", line)            # "(23 )"  -> "(23)"
    line = re.sub(r"(\d)\s+,(\d)", r"\1,\2", line)  # "4 ,089" -> "4,089"
    line = re.sub(r"(\d),\s+(\d)", r"\1,\2", line)  # "4, 089" -> "4,089"
    return _repair_split_digits(line, split_cells)


# W-33 root cause. On some prospectus annexure pages pdfplumber inserts a space
# after the FIRST character of every numeric cell: "19,266.76" comes back as
# "1 9,266.76", "12.78" as "1 2.78", "0.73" as "0 .73". The old repairs covered
# only a space ADJACENT TO THE COMMA ("4 ,089" / "4, 089"), so the leading digit
# became its own token and the row's trailing-N alignment silently read
# 13,970.10 as 3,970.10 and 10,245.68 as 245.68 (Deepa Jewellers RHP, page 256).
#
# The repair is deliberately conservative: it fires only when a line carries at
# least TWO isolated single-digit tokens each followed by whitespace and a
# decimal number. On a correctly tokenised money row ("19,277.25 14,001.00") the
# digit before every space is part of a longer number, so the lookbehind blocks
# every match and the line is returned untouched.
SPLIT_DIGIT = re.compile(r"(?<![\d.,])(\d)\s+(?=[\d,]*\.\d)")


# One split cell on a line that shows split cells: join it only when a decimal value stands just
# before it. A digit after the label is a note number ("Revenue from operations 2 1,090.52", HD Fire).
SPLIT_DIGIT_AFTER_VALUE = re.compile(r"(\.\d+\)?\s+)(\d)\s+(?=[\d,]*\.\d)")


def _repair_split_digits(line, split_cells=False):
    found = len(SPLIT_DIGIT.findall(line))
    if found >= 2:
        return SPLIT_DIGIT.sub(r"\1", line)
    if found == 1 and split_cells:
        return SPLIT_DIGIT_AFTER_VALUE.sub(r"\1\2", line)
    return line


# "Profit for the year ended March 31, 2026 divided by ...": the date's digits are not amounts
# (Fusion Klassroom read "31, 2026" as a profit of 312026).
_WRITTEN_DATE = re.compile(
    r"\b(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+"
    r"\d{1,2}(?:st|nd|rd|th)?\s*,\s*|\d{1,2}(?:st|nd|rd|th)?\s+(?:January|February|March|April|May|June|July|"
    r"August|September|October|November|December)\s*,?\s*)20\d\d\b", re.I)


def money_values(line):
    """All money-like numbers on a line; accounting-negatives (parens) handled."""
    out = []
    for tok in MONEY.findall(_normalize_numbers(_WRITTEN_DATE.sub(" ", line))):
        neg = tok.startswith("(") and tok.endswith(")")
        n = tok.strip("()").replace(",", "")
        if n in ("", "-"):
            continue
        try:
            v = float(n)
        except ValueError:
            continue
        out.append(-v if neg else v)
    return out


# W-35: the unit phrase may carry a currency glyph/word between "in" and the unit
# ("(All amounts are in Rs million)", "(in ` millions)"), and pdfplumber emits the
# rupee sign as a glyph. Matching "in <unit>" literally missed those and silently
# fell through to the "lakhs" default on a document that says million.
UNIT_PHRASE = re.compile(
    r"in\s+(?:(?:₹|`|rs\.?|inr|rupees?|indian\s+rupees)\s*)?['‘’]?"
    r"(lakh|cror|million|thousand|000['’]?s?\b)", re.I)


def detect_unit_detail(text):
    """(unit, phrase) read from THIS text, or (None, None) when unstated.

    Returns the matched phrase so the caller can report WHICH statement it used
    (W-35) instead of an unattributable unit.
    """
    # A unit stated for a share count ("shares in lakhs") is not the money unit.
    m = next((u for u in UNIT_PHRASE.finditer(text or "")
              if not re.search(r"\b(?:shares|number)\b[^\n,;]{0,15}$", text[:u.start()], re.I)), None)
    if not m:
        return None, None
    stem = m.group(1).lower()
    unit = {"lakh": "lakhs", "cror": "crores", "million": "millions"}.get(stem, "thousands")
    return unit, m.group(0).strip()


def detect_unit(text):
    unit, _phrase = detect_unit_detail(text)
    # SME RHP default; the caller still gates on `unitStated` before writing money.
    return unit or "lakhs"


def extract(pdf_path, issue_size_rupees=None, segment="MAINBOARD"):
    import pdfplumber

    page_texts = []
    with pdfplumber.open(pdf_path) as pdf:
        # W-137: release each page's pdfplumber cache as we go rather than
        # holding the whole document's char/object cache alive at once.
        for i, p in enumerate(pdf.pages):
            page_texts.append((i, without_padding_spaces(p).extract_text() or ""))
            p.close()
    out = extract_from_texts(page_texts, issue_size_rupees=issue_size_rupees,
                             segment=segment)
    out["pages"] = len(page_texts)
    return out


# W-128 round 3: the real discriminator for an unanchored doc-wide label match
# (EBITDA / Net worth can legitimately sit mid-line, e.g. "Total equity / Net
# worth 4,083.20 ...", and its footnote/unit annotation may itself carry
# letters, e.g. "EBITDA (i) (₹ million) 1,463.37 ...") is NOT its position on
# the line — it's whether what FOLLOWS the label has any PROSE word OUTSIDE a
# parenthesised/bracketed annotation. A narrative sentence ("Net worth has
# been computed in the manner as specifies in Regulation 2(1) ...") fails this
# even though it may carry enough incidental numbers to satisfy the column
# count; a real row's only letters (if any) live inside "(i)" / "(₹ million)"
# style annotations.
_PAREN_GROUP = re.compile(r"\([^()]*\)|\[[^\]]*\]")
_HAS_LETTER = re.compile(r"[A-Za-z]")


# A KPI table may carry a "Units" column between the label and the figures ("EBITDA(7) in ₹ million
# 793.68"). Refusing that row left the company's own table unread.
_UNIT_CELL = re.compile(
    # "in million" with no currency mark: extract_filing blanks the rupee glyph before this reader sees the row.
    r"^\s*(?:(?:in\s+)?(?:₹|`|\bRs\b\.?|\bINR\b\.?)\s*(?:in\s+)?|in\s+)(million|mn|lakh|lac|crore|cr)s?\b\.?",
    re.I)
_CELL_UNITS = {"million": "millions", "mn": "millions", "lakh": "lakhs", "lac": "lakhs",
               "crore": "crores", "cr": "crores"}


def _unit_cell(line, label_end):
    """(unit named in the row's "Units" cell or None, the rest of the row without parentheses)."""
    tail = _PAREN_GROUP.sub(" ", line[label_end:])
    cell = _UNIT_CELL.match(tail)
    if not cell:
        return None, tail
    return _CELL_UNITS[cell.group(1).lower()], tail[cell.end():]


# "Net worth(3), as restated (C) 1,374.49 ...": the qualifier after the label says whose figure it is, not
# that the row is prose.
_RESTATED_QUALIFIER = re.compile(r"\s*(?:\(\d{1,2}\))?\s*,?\s*as\s+restated\b(?:\s*\([A-Z]\))?", re.I)


def _label_end(line, end):
    """Where the row's figures may start: past an "as restated" qualifier that follows the label."""
    qualifier = _RESTATED_QUALIFIER.match(line, end)
    return qualifier.end() if qualifier else end


def _is_clean_data_row(line, label_end):
    return not _HAS_LETTER.search(_unit_cell(line, label_end)[1])


def _align_factory(column_fy, annual_years):
    """Build an aligner for a known column structure (closes over the FY mapping).

    `column_fy` lists the fiscal year for every data column, left to right, with
    `None` for leading interim (nine-month / stub) columns. A row's money tokens
    may be preceded by up to TWO leading note tokens (a Sr.No. column, a
    Note-No. column, a footnote-marker digit — each a bare or parenthesised
    1-2 digit integer, never a real monetary figure), so the TRAILING
    len(column_fy) tokens are taken and mapped positionally; only annual
    (non-None) columns are emitted.

    W-128: the leading-noise allowance is capped at exactly the note-token
    shape above, up to two of them. A wider row — e.g. a peer-comparison table
    repeating the same header across several companies — carries many more
    values than the header's own year count (and they are not note-shaped)
    and MUST NOT be read as this table's data; the old unbounded `>=` allowed
    exactly that.
    """
    ncols = len(column_fy)
    NOTE_TOKEN = re.compile(r"^\(?\d{1,2}\)?$")

    def align(line):
        tokens = MONEY.findall(_normalize_numbers(_WRITTEN_DATE.sub(" ", line)))
        vals = money_values(line)
        # "Net Profit after tax (4) 97.88 40.24": the first year's figure wrapped to another line and the
        # footnote mark took its place (Nityas). A bare "(4)" before decimals is a mark, never a loss.
        if (len(tokens) > 1 and len(tokens) == len(vals) and re.match(r"^\(\d{1,2}\)$", tokens[0])
                and all("." in t for t in tokens[1:])):
            tokens, vals = tokens[1:], vals[1:]
        extra = len(vals) - ncols
        if ncols >= 1 and 0 <= extra <= 2 and len(tokens) == len(vals):
            leading = tokens[:extra]
            if all(NOTE_TOKEN.match(t) for t in leading):
                tail = vals[-ncols:]
                return {column_fy[i]: tail[i] for i in range(ncols) if column_fy[i] is not None}
        if len(vals) == len(annual_years):  # row carries only the annual columns
            return {annual_years[i]: vals[i] for i in range(len(vals))}
        return None

    return align


def _parse_pnl_page(text):
    """Try to parse one candidate P&L page into {unit, years, metrics, align, score}.

    Returns None when the page is not a usable P&L data page (no annual header, no
    revenue/total-income anchor row, or zero aligned metrics). The caller iterates
    EVERY candidate page and keeps the richest — instead of breaking on the first
    title match, which on mainboard prospectuses is often a summary/index page with
    the title but no data rows (issue #67).
    """
    # W-128: an SME RHP's KPI/summary table ("Key Performance Indicators ...")
    # carries the same revenue/EBITDA/PAT/net-worth rows the mainboard
    # "Statement of Profit and Loss" title carries, just under a different
    # section heading — accept either as the anchor. W-133: which of the two
    # anchors matched is remembered (`isKpiTable`) so the caller can prefer the
    # KPI table as the CANONICAL source when both exist in the same document —
    # a restated P&L page frequently carries MORE PNL_METRICS rows (it has its
    # own revenue/totalIncome/profit/eps, where the KPI table may lack EPS or
    # total income) and would otherwise outscore and displace the KPI table
    # entirely, rather than merely filling its gaps.
    is_kpi_table = bool(re.search(r"key\s+performance\s+indicators", text, re.I))
    if not (is_kpi_table or re.search(r"(statement|information|summary)\s+of\s+profit\s*(?:and|&)\s*loss", text, re.I)):
        return None

    lines = text.split("\n")
    # The header is everything before the first data (revenue / total income) row —
    # isolate it so column-year counting is not polluted by dates inside notes.
    data_start = next(
        (i for i, ln in enumerate(lines)
         # Review round 1 (MINOR 4): "R evenue from operations" / "T otal
         # income" are split by pdfplumber the same way the rows are.
         if re.search(r"revenue\s+from\s+operations|total\s+income",
                      _rejoin_split_initial(ln), re.I)),
        None,
    )
    if data_start is None:
        return None
    header = "\n".join(lines[:data_start]) or text

    # W-128 review: the YEAR header is read only from the block of lines
    # immediately above the data row — walk upward at most 8 lines and stop at
    # the first line (plus its wrapped continuation) that parses as a year
    # header. A prose sentence naming an unrelated fiscal year much higher up
    # the page ("... as required for FY 2018-19") must never inject a phantom
    # column into a table it has nothing to do with.
    window = _repair_wrapped_header(lines[max(0, data_start - 8):data_start])
    stacked = _numeric_date_columns(window)
    if stacked is None:
        stacked = _part_date_then_years(window)
    if stacked is None:
        stacked = _interim_beside_march(window)
        if stacked is not None and _ANOTHER_COMPANYS_SUMMARY.search(text):
            return None
    if stacked is None:
        stacked = _mixed_wrapped_columns(window)
    if stacked is None:
        stacked = _stacked_header_columns(window)
    # Ordinal day headings ("30th September") are newly paired: the same refusal applies.
    if (stacked is not None and any(re.search(r"\b(?:30th|31st)\b", ln) for ln in window)
            and _ANOTHER_COMPANYS_SUMMARY.search(text)):
        return None
    if stacked == "UNRESOLVED":
        # Item 46 round 2 (OD-165, fail closed): a stacked header whose period
        # line and year line do not pair column for column is not guessed at.
        return None
    if stacked is not None:
        column_fy = stacked
        annual_years = [y for y in column_fy if y is not None]
        return _finish_pnl_page(text, lines, column_fy, annual_years, is_kpi_table)
    year_header = None
    for i in range(len(window) - 1, -1, -1):
        candidate = window[i]
        prose = bool(_PROSE_LINE.search(candidate)
                     or (i + 1 < len(window) and _PROSE_LINE.search(window[i + 1])))
        if i + 1 < len(window):
            candidate = candidate + "\n" + window[i + 1]
        if _year_header_years(candidate):
            year_header = candidate
            break
    if year_header is None:
        return None
    annual_years = _year_header_years(year_header)
    annual_years.sort(reverse=True)
    # Fail closed: a restated table carries at least two fiscal years, so one parsed
    # year means the header was misread and every row would be mis-aligned
    # (Gujarat Victory p137 put a part-year figure under FY2024).
    if len(annual_years) < 2:
        return None

    interim = _count_interim_columns(header, "\n".join(window))
    # A sentence is only trusted as the column header when the table has no part period: with one,
    # the sentence names periods the table may not print.
    if prose and interim and _PART_PERIOD.search("\n".join(window)):
        return None
    column_fy = ([None] * interim) + annual_years
    return _finish_pnl_page(text, lines, column_fy, annual_years, is_kpi_table)


# Item 46 round 2 (OD-165, §5.6 C): a mainboard restated summary often STACKS its
# column header - the period ends on one line ("June 30, June 30, March 31,
# March 31, March 31,") and their years on the next ("2026 2025 2026 2025 2024").
# Read as one string only the last "March 31,\n2026" joins, so the table read as
# a single 2026 column and was dropped (NSE RHP p87). The two lines are paired
# column for column: a March 31 period is that fiscal year; any other period end
# (a June / September / December stub) is an interim column, read and dropped.
_MONTHS = (r"January|February|March|April|May|June|July|August|September|October|"
           r"November|December")
_PERIOD_END = re.compile(r"(?:\b(%s)\s+(\d{1,2}),?|\b(\d{1,2})(?:st|nd|rd|th)?\s+(%s)\b)" % (_MONTHS, _MONTHS), re.I)
_YEARS_ONLY_LINE = re.compile(r"^\s*(?:20\d{2}\s*){2,}$")
_INLINE_YEAR = re.compile(r"\s*,?\s*(20\d{2})")
# A sentence naming fiscal years is not a column header (Sobo Films p179 read "March 31, 2026,
# March 31, 2025 and March 31, 2024 from our Restated Financial Statements" as three columns).
_PART_PERIOD = re.compile(r"\b(?:period|months)\s+ended\b", re.I)
_PROSE_LINE = re.compile(r"\b(?:our|we|are|were|has|have|been|below)\b", re.I)


# Item 46 round 2: pdfplumber splits the initial capital off some row labels on
# real mainboard pages ("T otal income", "P rofit for the period", NSE RHP p87),
# so "total\s+income" missed the row. Only the label is rejoined, only a single
# capital followed by a lowercase word; the figures are untouched.
_SPLIT_INITIAL = re.compile(r"^(\s*[A-Z]) (?=[a-z]{2,}\b)")


# SME statements head their columns with numeric dates ("30.06.2026 31.03.2026 31.03.2025"), or with
# "30-Sep-26 31-Mar- 31-Mar-" and the two-digit years wrapped onto the next line. Neither is a form the
# year reader knows, so no column was found and the document gave no figures at all.
_MONTH_NUM = {m: i for i, m in enumerate(
    "jan feb mar apr may jun jul aug sep oct nov dec".split(), 1)}
_NUMERIC_DATE = re.compile(
    r"(?<![\d./-])(\d{1,2})(?:([./-])(0?[1-9]|1[0-2])\2(20\d{2}|\d{2}(?!\d))"
    r"|-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*-(20\d{2}|\d{2}(?!\d))?)(?![\d./])",
    re.I)
# The only words a date header line may carry beside its dates. Anything else is prose, not a header.
_HEADER_WORDS = re.compile(r"\b(?:particulars?|notes?|no|sr|as|at|on|for|the|period|year|ended|unit)\b", re.I)
_WRAPPED_YEARS = re.compile(r"^[^0-9]*((?:(?:20)?\d{2}(?:\s+|$))+)$")
# "Particulars on August 31,2026 2026 2025 2024": the part period carries its own year and the
# March years stand bare beside it, under a "31st March" or "Fiscal" title.
_PART_DATE_THEN_YEARS = re.compile(
    r"(?:\b(?:January|February|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s*"
    r"|\b\d{1,2}(?:st|nd|rd|th)?[./-](?:0?[124-9]|1[012])[./-])20\d{2}[\^*#]*((?:\s+20\d{2}[\^*#]*){2,})\s*$", re.I)
_MARCH_TITLE = re.compile(r"31(?:st)?\s+March|March\s+31|\bFiscals?\b", re.I)


def _part_date_then_years(window):
    for i in range(len(window) - 1, -1, -1):
        m = _PART_DATE_THEN_YEARS.search(window[i])
        if not m or re.search(r"[A-Za-z0-9]", _HEADER_WORDS.sub(" ", window[i][:m.start()])):
            continue
        if not any(_MARCH_TITLE.search(ln) for ln in window[max(0, i - 4):i]):
            continue
        years = [int(y) for y in re.findall(r"20\d{2}", m.group(1))]
        if years != sorted(set(years), reverse=True):
            return "UNRESOLVED"
        return [None] + years
    return None


_MARCH_DATE = re.compile(r"\bMarch\s+31,?\s*(20\d{2})", re.I)
_STUB_ENDS_LINE = re.compile(r"^\s*(?:(?:June|September|December)\s+(?:30|31),?\s*)+$", re.I)
_STUB_WORD_LINE = re.compile(r"^\s*(?:June|September|December)\s*$", re.I)
_STUB_YEAR_LINE = re.compile(r"^\s*(?:30|31),\s*(20\d{2})[\^*#]*\s*$")


def _descending(years):
    return len(years) >= 2 and all(a - b == 1 for a, b in zip(years, years[1:]))


_COLUMN_WORD = re.compile(
    r"(?P<part>(?:for\s+the\s+)?\bsix\b|\bas\s+of\s+and\s+for\b)|(?P<year>\bfor\s+the\b|\byears?\b|\bfiscals?\b)", re.I)


# A note's summary of a joint venture or subsidiary, not the issuer's statement.
_ANOTHER_COMPANYS_SUMMARY = re.compile(
    r"(?m)^\s*(?:\([a-z]{1,4}\)\s*)?summari[sz]ed\b|summari[sz]es\s+the\s+financial\s+information\s+of|"
    r"financial\s+information\s+of\s+(?:the\s+)?(?:joint\s+venture|associate|subsidiar)|"
    r"joint\s+venture\s+company|interest\s+in\s+(?:a\s+|the\s+)?(?:joint\s+venture|associate)", re.I)


def _interim_beside_march(window):
    """Two wrapped headings where the part periods stand left of the March years: column_fy, or None.

    "... period ended March 31, 2026 March 31, 2025 March 31, 2024 / September 30, September 30, /
    2026 2025" (Social Worth) and "For the Fiscal ... six months / 2026 2025 2024 / September /
    30, 2026*" (Sillverton). Every count and year order must agree, else None.
    """
    head = " ".join(window)
    # The part periods are read as the left-hand columns only when the line that names the columns
    # names one first. A line carrying a year is a title or a date row, not that line.
    named = next((m for m in (_COLUMN_WORD.search(ln) for ln in window if not re.search(r"20\d{2}", ln)) if m), None)
    if not named or not named.group("part"):
        return None
    for i in range(len(window) - 2):
        march = [int(y) for y in _MARCH_DATE.findall(window[i])]
        if not march and i:
            # "... ended March ended March / ended ended 31, 2026 31, 2025" (Social Worth).
            days = [int(y) for y in re.findall(r"\b31\s*,\s*(20\d{2})", window[i])]
            if len(days) == len(re.findall(r"\bMarch\b", window[i - 1])):
                march = days
        if _descending(march) and _STUB_ENDS_LINE.match(window[i + 1]) and _YEARS_ONLY_LINE.match(window[i + 2]):
            stubs = [int(y) for y in re.findall(r"20\d{2}", window[i + 2])]
            ends = len(_PERIOD_END.findall(window[i + 1]))
            if len(stubs) == ends and stubs[0] >= march[0] and stubs == sorted(set(stubs), reverse=True):
                return [None] * ends + march
        # "ended ended March 31, March 31, March 31, / September 30, September 30, 2026 2025 2024 /
        # 2026 2025": the March years stand after the part-period ends, their own years on the line below.
        bare = len(re.findall(r"\bMarch\s+31,(?!\s*20\d{2})", window[i], re.I))
        ends = list(_PERIOD_END.finditer(window[i + 1]))
        first_year = re.search(r"20\d{2}", window[i + 1])
        if (bare >= 2 and ends and _YEARS_ONLY_LINE.match(window[i + 2])
                and first_year and ends[-1].end() <= first_year.start()):
            march = [int(y) for y in re.findall(r"20\d{2}", window[i + 1])]
            stubs = [int(y) for y in re.findall(r"20\d{2}", window[i + 2])]
            if (len(march) == bare and _descending(march) and len(stubs) == len(ends)
                    and stubs[0] >= march[0] and stubs == sorted(set(stubs), reverse=True)):
                return [None] * len(ends) + march
        years = [int(y) for y in re.findall(r"20\d{2}", window[i])]
        if (_YEARS_ONLY_LINE.match(window[i]) and _descending(years) and _STUB_WORD_LINE.match(window[i + 1])
                and re.search(r"\bFiscals?\b", head, re.I)):
            stub = _STUB_YEAR_LINE.match(window[i + 2])
            if stub and int(stub.group(1)) == years[0]:
                return [None] + years
    return None


# "September 30, September 30, March 31, 2026 March 31, 2025" over "2026 2025": only the dates that did not
# fit their year on the line have it wrapped below, so neither line alone is a column header.
_NAMED_DATE = re.compile(
    r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+"
    r"(\d{1,2}),?(?:\s*(20\d{2})\b)?", re.I)


def _mixed_wrapped_columns(window):
    """column_fy for a header where some dates carry their year and the rest wrap to the next line;
    None when the window has no such header, "UNRESOLVED" when the two do not pair."""
    for i in range(len(window) - 2, -1, -1):
        dates = list(_NAMED_DATE.finditer(window[i]))
        bare = sum(1 for m in dates if not m.group(3))
        below = _WRAPPED_YEARS.match(window[i + 1])
        if not below or not 0 < bare < len(dates) or re.search(r"[A-Za-z0-9]", _NAMED_DATE.sub(" ", window[i])):
            continue
        wrapped = below.group(1).split()
        if len(wrapped) != bare:
            return "UNRESOLVED"
        column_fy = []
        for m in dates:
            year = int(m.group(3) or wrapped.pop(0))
            column_fy.append(year if (m.group(1).lower(), int(m.group(2))) == ("march", 31) else None)
        years = [y for y in column_fy if y is not None]
        if len(years) < 2 or years != sorted(set(years), reverse=True):
            return "UNRESOLVED"
        return column_fy
    return None


def _numeric_date_columns(window):
    """column_fy for a numeric-date header line in `window` (left to right; None for a part period),
    None when there is none, "UNRESOLVED" when there is one that does not read cleanly."""
    for i in range(len(window) - 1, -1, -1):
        dates = list(_NUMERIC_DATE.finditer(window[i]))
        if len(dates) < 2 or re.search(r"[A-Za-z0-9]", _HEADER_WORDS.sub(" ", _NUMERIC_DATE.sub(" ", window[i]))):
            continue
        bare = sum(1 for m in dates if m.group(5) and not m.group(6))
        wrapped = []
        if bare:
            below = _WRAPPED_YEARS.match(window[i + 1]) if i + 1 < len(window) else None
            wrapped = below.group(1).split() if below else []
            if len(wrapped) != bare:
                return "UNRESOLVED"
        column_fy = []
        for m in dates:
            month = int(m.group(3)) if m.group(3) else _MONTH_NUM[m.group(5)[:3].lower()]
            year = m.group(4) or m.group(6) or wrapped.pop(0)
            year = int(year) + (2000 if len(year) == 2 else 0)
            column_fy.append(year if (month, int(m.group(1))) == (3, 31) else None)
        years = [y for y in column_fy if y is not None]
        # A restated table carries at least two fiscal years, newest first, each once.
        if len(years) < 2 or years != sorted(set(years), reverse=True):
            return "UNRESOLVED"
        return column_fy
    return None


def _rejoin_split_initial(line):
    return _SPLIT_INITIAL.sub(lambda m: m.group(1), line)


def _stacked_header_columns(window):
    """column_fy for a stacked period/year header in `window`, None when the
    window has no stacked header, or "UNRESOLVED" when it has one whose two
    lines do not pair (a count mismatch, a March 31 period carrying a year of its
    own, or a fiscal year named twice) - never a guessed column map.

    A part period may print its own year beside March 31 columns that take
    theirs from the line below, with a label line between the two (Sobo Films
    p179: "As July 31, 2026 As March 31, As March 31, / Particulars Unit /
    2026 2025")."""
    for i in range(len(window) - 1, 0, -1):
        if not _YEARS_ONLY_LINE.match(window[i]):
            continue
        at = i - 1
        skipped = bool(at and not _PERIOD_END.search(window[at]) and not re.search(r"\d", window[at]))
        if skipped:
            at -= 1
        periods = list(_PERIOD_END.finditer(window[at]))
        if not periods:
            continue
        years = [int(y) for y in re.findall(r"20\d{2}", window[i])]
        inline = [_INLINE_YEAR.match(window[at], m.end()) for m in periods]
        march = [(m.group(1) or m.group(4)).lower() == "march" and int(m.group(2) or m.group(3)) == 31
                 for m in periods]
        if (sum(1 for y in inline if y is None) != len(years)
                or any(y and is_march for y, is_march in zip(inline, march))
                or len(re.findall(r"20\d{2}", window[at])) != sum(1 for y in inline if y)):
            if skipped:
                # Across a label line only an exact pairing counts; a title such as "For the Year
                # ended on March 31" above bare years is left to the single-line reading.
                continue
            return "UNRESOLVED"
        below = iter(years)
        column_fy = []
        for own, is_march in zip(inline, march):
            year = None if own else next(below)
            column_fy.append(year if is_march else None)
        annual = [y for y in column_fy if y is not None]
        if not annual or len(set(annual)) != len(annual):
            return "UNRESOLVED"
        return column_fy
    return None


# A row that only mentions the metric is not the metric: "Contribution to revenue
# from operations of top 1 / 3 / 5 / 10 customers" was read as revenue (Kratikal).
_NOT_THE_METRIC_ROW = re.compile(
    r"\bcontribution\b|\btop\s*\d|\bcustomers?\b|\bsuppliers?\b|\bpercentage\b|"
    r"\bconcentration\b|\bgrowth\b|%\s*of\b", re.I)

# A formula footnote ("revenue from operations * 365 days (366 days for Fiscal 2024)") names a metric and
# prints year-like numbers, but it is not a row of figures (Kanohar prospectus p255).
_DAY_COUNT = re.compile(r"\b36[56]\s*days\b", re.I)

# Two header layouts where pdfplumber breaks a date across lines.
_YEARS_WITH_MARCH = re.compile(r"^\s*20\d{2}(?:\s+March,?\s*20\d{2})+\s*$", re.I)
_DAY_THEN_YEARS = re.compile(r"^\s*(30|31),?\s+((?:20\d{2}\s*){2,})$")
_BARE_STUB_MONTH = re.compile(r"\b(June|September|December)\s+(?=March)", re.I)


_YEARS_AFTER_DAY = re.compile(r"^\s*(?:31\s*,\s*20\d{2}\s*){2,}$")


def _repair_wrapped_header(window):
    """"31st March, As at 31st As at 31st / 2026 March, 2025 March, 2024" and
    "ended June March 31, March 31, / 30, 2026 2026 2025" rewritten so each column
    keeps its own period end (Kratikal p56, Gujarat Victory p84)."""
    out = list(window)
    # "Year ended March Year ended March / Particulars Note No. / 31, 2026 31, 2025" (Fusion Klassroom).
    for i, ln in enumerate(out):
        days = _YEARS_AFTER_DAY.match(ln)
        years = days and re.findall(r"20\d{2}", ln)
        if years and any(len(re.findall(r"\bMarch\b", above, re.I)) == len(years) for above in out[max(0, i - 2):i]):
            out[i] = " ".join("March 31, %s" % y for y in years)
    ordinal = any(re.search(r"\b31st\b", ln) for ln in out)
    for i, ln in enumerate(out):
        if ordinal and _YEARS_WITH_MARCH.match(ln):
            out[i] = " ".join("31 March %s" % y for y in re.findall(r"20\d{2}", ln))
        day = _DAY_THEN_YEARS.match(ln)
        if day and i and _BARE_STUB_MONTH.search(out[i - 1]):
            out[i - 1] = _BARE_STUB_MONTH.sub(
                lambda m: "%s %s, " % (m.group(1), day.group(1)), out[i - 1], count=1)
            out[i] = day.group(2)
    return out


_COMPANY_SUFFIX = re.compile(r"\b(?:Limited|Ltd\.?)(?![a-z])", re.I)


_COLUMN_YEARS_LINE = re.compile(
    r"^\s*(?:Particulars\s+)?(?:(?:(?:March\s+31\s*,?|31\s+March\s*,?|Fiscal|FY)\s*)20\d\d\s*){2,}$", re.I)


def _in_peer_table(lines, i):
    """A row under a heading that names two or more companies has one column per COMPANY, not
    per year (LCC Projects: "Net Worth 8,884.11 6,299.50 12,327.07" is three companies)."""
    for ln in reversed(lines[max(0, i - 40):i]):
        # A header of distinct years between them: the row's columns are years, whatever prose above
        # names two companies (Elevate) or says "private limited ... public limited" (Glass Wall).
        years = _COLUMN_YEARS_LINE.match(ln) and re.findall(r"20\d\d", ln)
        if years and len(set(years)) == len(years):
            return False
        if len(_COMPANY_SUFFIX.findall(ln)) >= 2 and len(ln.split()) < 20:
            return True
    return False


# E-doc-ebitda-peer-table. A peer comparison table has one column per COMPANY: Transline's DRHP p182
# prints "EBITDA 793.68 1,232.40 131.13" for Transline FY2025, NEC India FY2024 and SNR eDatas FY2024,
# and it was read as Transline's FY2025, FY2024 and FY2023. Neither peer is named "Limited".
_PERIOD_LABEL = (r"\(?\s*(?:FY|Fiscal)\s*'?\d{2,4}(?:\s*-\s*\d{2})?"
                 r"(?:\s+to\s+(?:FY|Fiscal)\s*'?\d{2,4})?\s*\)?")
_PERIOD_ONLY_LINE = re.compile(r"^\s*(?:%s\s*){2,}$" % _PERIOD_LABEL, re.I)
_PEER_HEADING = re.compile(
    r"^\W*(?:exhibit\s+\d+\s*[:.\-]\s*)?(?:\(?[A-Z0-9]{1,3}[.)]\s*)?(?:key\s+)?"
    r"(?:(?:listed\s+)?(?:industry\s+)?peers?\s+(?:group\s+)?(?:comparison|profiling|analysis)"
    r"|comparison\s+(?:of|with)\b[^.]{0,90}?\bpeers?\b)", re.I)
_NOT_AN_AMOUNT_ROW = re.compile(r"%|\bmargin\b|\bratio\b|\bper\b|\bbefore\b", re.I)
# "EBITDA to Total Income 0.22" or "PAT / Revenue": the metric named there is a denominator.
_DENOMINATOR = re.compile(r"(?:\bto|\bof|\bon|\bper|\bover|\bby|/)\s*$", re.I)


def _in_comparison_table(lines, i):
    """True when the columns around row `i` are not this company's years: the same year is printed
    under two columns, or the row sits under a peer comparison heading."""
    # Looking up, the row's own header ends the search: a repeated year above it is another table's.
    for ln in reversed(lines[max(0, i - 40):i]):
        if _repeats_a_year(ln):
            return True
        if _is_own_year_header(ln):
            break
    if any(_repeats_a_year(ln) for ln in lines[i:i + 4]):
        return True
    return any(_is_peer_heading(ln) for ln in lines[max(0, i - 60):i])


def _period_labels(line):
    if not _PERIOD_ONLY_LINE.match(line):
        return []
    return [re.sub(r"[\s()']", "", m).lower() for m in re.findall(_PERIOD_LABEL, line, re.I)]


def _repeats_a_year(line):
    labels = _period_labels(line)
    return len(set(labels)) < len(labels)


def _is_own_year_header(line):
    """A header line of two or more different years: one column per year."""
    labels = _period_labels(line) or (_COLUMN_YEARS_LINE.match(line) and re.findall(r"20\d\d", line)) or []
    return len(labels) > 1 and len(set(labels)) == len(labels)


def _is_peer_heading(line):
    return len(line.split()) <= 14 and bool(_PEER_HEADING.match(line))


def _years_named(line):
    """Every year `line` names: "Fiscal 2025", "FY25", "March 31, 2025" or "31-Mar-25"."""
    years = {int(b) if b else 2000 + int(a) for a, b in _HEADER_YEAR.findall(line)}
    years.update(int(y) + (2000 if len(y) == 2 else 0)
                 for y in (m.group(4) or m.group(6) for m in _NUMERIC_DATE.finditer(line)) if y)
    return years


def _continues_peer_table(previous, lines, i):
    """Row `i` sits at the top of a page that carries on the previous page's peer comparison: nothing
    above it on this page names years or opens a new comparison (AppL Containers DRHP p146)."""
    above = lines[:i]
    if not previous or any(_is_peer_heading(ln) or _period_labels(ln) for ln in above):
        return False
    # Two different years above the row, on one line or one per line, head the page's own columns.
    if len(set().union(*(_years_named(ln) for ln in above))) > 1:
        return False
    carried = previous + lines[:i]
    return _in_comparison_table(carried, len(carried)) or _in_peer_table(carried, len(carried))


def _table_disagrees_with_statement(lines, i, align, statement, page_unit, unit):
    """True when the table around row `i` prints revenue, total income or profit that differ from
    the restated statement's for the same year: its columns are another company's, or another
    basis, so no other row of it can be trusted."""
    for ln in lines[max(0, i - 30):i + 11]:
        ln = _rejoin_split_initial(ln)
        if (_NOT_AN_AMOUNT_ROW.search(ln) or _NOT_THE_METRIC_ROW.search(ln) or _SEGMENT_PROFIT.search(ln)
                or _DAY_COUNT.search(ln)):
            continue
        for rx, key in PNL_METRICS:
            # EPS and EBITDA are defined differently from table to table (Sonaselection, Hy-Tech).
            if key not in ("revenue", "totalIncome", "profit") or key not in statement:
                continue
            match = rx.search(ln)
            if not match or _DENOMINATOR.search(ln[:match.start()]):
                continue
            mapped = align(ln)
            if not mapped:
                continue
            row_unit = _unit_cell(ln, match.end())[0] or page_unit
            if row_unit and unit:
                mapped = _in_unit(key, mapped, row_unit, unit)
            for year, value in mapped.items():
                own = statement[key].get(year)
                if own is not None and abs(value - own) > 0.01 * max(abs(value), abs(own), 1.0):
                    return True
    return False


# "Revenue CAGR Fiscal 2023 to Fiscal 2025" is a row label, not a table's column header.
_YEAR_SPAN = re.compile(r"\b(?:FY|Fiscal)\s*'?\d{2,4}\s+to\s+(?:FY|Fiscal)\s*'?\d{2,4}", re.I)


_CAPITALISATION = re.compile(
    r"capitali[sz]ation\s+statement|as\s+adjusted\s+for\s+(?:the\s+)?(?:issue|offer)|pre[\s-]*issue\s+as\s+at",
    re.I)
_HEADER_YEAR = re.compile(r"\bFY\s?'?(\d{2})\b|\b(20[12]\d)\b")


def _in_other_table(lines, i, columns):
    """A row whose own table header is not this statement's: it names a company beside its years
    (a peer in an industry report: Kanohar read Hitachi Energy's EBITDA), or lists the years in the
    opposite order, so mapping by the statement's columns would swap them."""
    years = [y for y in columns if y is not None]
    # A capitalisation statement's two columns are "before" and "after the issue", not two years.
    if any(_CAPITALISATION.search(ln) for ln in lines[max(0, i - 25):i]):
        return True
    for ln in reversed(lines[max(0, i - 40):i]):
        found = [int(b) if b else 2000 + int(a)
                 for a, b in _HEADER_YEAR.findall(_YEAR_SPAN.sub(" ", ln))]
        # "31-Mar-24 31-Mar-25 31-Mar-26" heads its columns too (ECO Fuel's working capital table).
        dated = [int(y) + (2000 if len(y) == 2 else 0)
                 for y in (m.group(4) or m.group(6) for m in _NUMERIC_DATE.finditer(ln)) if y]
        if len(set(dated)) >= 2:
            found = dated
        if len(set(found)) < 2 or len(ln.split()) > 14:
            continue
        if _COMPANY_SUFFIX.search(ln):
            return True
        if len(years) < 2:
            return False
        ascending = found[0] < found[1]
        return ascending != (years[0] < years[1])
    return False


# A P&L row is one reading of EPS, and a scanned row can split a figure and lose a cell (Wiscon read
# 2.37 / 3.56 / 1 for 13.56 / 2.37 / -28.51) or print the pre-bonus figure (Paptech 711.92 for 7.05).
# An EPS series is emitted only when a second place in the same document agrees; else it is blank.
_BASIS_HEADING = re.compile(r"BASIS\s+(?:FOR|OF)\s+(?:THE\s+)?(?:ISSUE|OFFER)\s+PRICE")
_EPS_WORDS = re.compile(r"earnings?\s*(?:/\s*\(?loss\)?\s*)?per|\bEPS\b", re.I)
_EPS_TABLE_END = re.compile(
    r"P\s*/\s*E\b|price\s*/?\s*earning|return\s+on|net\s+asset|\bRoNW\b|industry", re.I)
_EPS_YEAR_ROW = re.compile(
    r"^\s*(?:\d{1,2}\.\s+)?(?:(?:for\s+the\s+)?(?:financial\s+|fiscal\s+)?year(?:\s+ended)?\s*,?\s*)?"
    r"(?:(?:march\s*31|31(?:st)?\s*march)\s*,?\s*|fiscal\s*|FY\s*)?"
    r"(20\d\d)(?:\s*-\s*(\d\d))?(?:\s*\([A-Za-z ]+\))?[*^#\s)]*\s(\(\s*-?[\d,]*\.\d+\s*\)|-?[\d,]*\.\d+)", re.I)
_DECIMAL = re.compile(r"\(\s*[\d,]*\.\d+\s*\)|-?(?<![\d.])[\d,]*\.\d+")
_EPS_TOLERANCE = 0.015
_SHARE_CHANGE = r"[\s-]*(?:bonus|split|sub[\s-]*division)"
_PRE_ISSUE_OF_SHARES = re.compile(r"\bpre" + _SHARE_CHANGE, re.I)
_POST_ISSUE_OF_SHARES = re.compile(r"\bpost" + _SHARE_CHANGE, re.I)


def _bonus_columns(header_lines):
    """"first" / "second" for the post-bonus (or post-split) half of a table that prints pre and
    post columns side by side, else None."""
    header = " ".join(header_lines)
    pre, post = _PRE_ISSUE_OF_SHARES.search(header), _POST_ISSUE_OF_SHARES.search(header)
    if not (pre and post):
        return None
    return "second" if pre.start() < post.start() else "first"


def _signed(token):
    number = float(token.strip("() ").replace(",", ""))
    return -number if token.startswith("(") else number


def _basis_eps(page_texts):
    """({year: basic EPS}, page) from the Basis for Issue Price table, which restates for bonus issues."""
    texts = dict(page_texts)
    for index, text in page_texts:
        if not _BASIS_HEADING.search(text or ""):
            continue
        lines = [ln for k in range(index, index + 4) for ln in (texts.get(k) or "").split("\n")]
        # The section names EPS in its preamble first (Atharva); the table is under a later mention.
        for start in (n for n, ln in enumerate(lines) if _EPS_WORDS.search(ln)):
            found, first = {}, None
            for at in range(start + 1, min(start + 16, len(lines))):
                ln = lines[at]
                row = _EPS_YEAR_ROW.match(ln)
                if row:
                    year = 2000 + int(row.group(2)) if row.group(2) else int(row.group(1))
                    value = row.group(3)
                    if not found:
                        first = at
                        post_half = _bonus_columns(lines[max(0, at - 6):at])
                    if post_half:
                        # The bonus-adjusted figure wins (E-DOC-pr1 decision_eps). A row whose
                        # cells do not split into two equal halves is not guessed at.
                        cells = _DECIMAL.findall(ln[row.start(3):])
                        if len(cells) % 2:
                            return {}, None
                        value = cells[len(cells) // 2 if post_half == "second" else 0]
                    found.setdefault(year, _signed(value))
                elif found and _EPS_TABLE_END.search(ln):
                    break
            if len(found) >= 2:
                if _standalone_beside_consolidated(lines, first):
                    return {}, None
                return found, index
    return {}, None


def _row_elsewhere(page_texts, values, skip):
    """True when an EPS row outside the pages in `skip` prints these figures side by side."""
    for index, text in page_texts:
        if index in skip or not _EPS_WORDS.search(text or ""):
            continue
        for ln in (text or "").split("\n"):
            if not re.search(r"\bbasic\b|\bdiluted\b|\bEPS\b|earnings", ln, re.I):
                continue
            row = [_signed(t) for t in _DECIMAL.findall(ln)]
            for at in range(len(row) - len(values) + 1):
                if all(abs(a - b) <= _EPS_TOLERANCE for a, b in zip(row[at:], values)):
                    return True
    return False


def prove_eps(page_texts, series, source_page):
    """The EPS series a second place in the document agrees with, or {}.

    `series` is the P&L reading {year: value}. The Basis for Issue Price table is the second place;
    when it differs from the P&L row it wins only if another EPS row prints the same figures. A
    text with no such section at all (a partial read) takes another EPS row that agrees."""
    if not series:
        return {}
    basis, page = _basis_eps(page_texts)
    years = sorted((int(y) for y in series), reverse=True)
    if not basis and not any(_BASIS_HEADING.search(t or "") for _i, t in page_texts):
        printed = {int(y): v for y, v in series.items()}
        row = [printed[y] for y in years]
        if any(_row_elsewhere(page_texts, r, {source_page}) for r in (row, row[::-1])):
            return printed
    if not basis or any(y not in basis for y in years):
        return {}
    proven = {y: basis[y] for y in years}
    if all(abs(proven[int(y)] - v) <= _EPS_TOLERANCE for y, v in series.items()):
        return proven
    values = [proven[y] for y in years]
    skip = {page, page + 1, page + 2, page + 3, source_page}
    if _row_elsewhere(page_texts, values, skip) or _row_elsewhere(page_texts, values[::-1], skip):
        return proven
    return {}


# The diluted half of the same table: two columns headed Basic then Diluted, or one headed both.
_TWO_EPS_COLUMNS = re.compile(
    r"\bbasic(?:\s+(?:EPS|earnings\s+per\s+share))?(?:\s*\([^)]*\))?[\s*^#]+diluted\b", re.I)
_ONE_EPS_COLUMN = re.compile(r"\bbasic(?:\s+earnings)?\s*(?:and|&|/)\s*diluted\b", re.I)
_DILUTED_SUBTABLE = re.compile(r"^\W*diluted\s+(?:eps|earnings)[^:=]*$", re.I)
_PRO_FORMA = re.compile(r"pro[\s-]*forma", re.I)
_STANDALONE = re.compile(r"stand[\s-]*alone", re.I)
_CONSOLIDATED = re.compile(r"consolidated", re.I)
_CONSOLIDATED_HEADING = re.compile(
    r"^\W*(?:(?:as\s+per|as\s+derived\s+from|derived\s+from|based\s+on|on)\b.{0,60})?(?:restated\s+)?consolidated\b", re.I)


def _standalone_beside_consolidated(lines, first):
    """True when the table starting at `first` is headed standalone and a consolidated EPS table
    follows it: the company's figure is then the other one, and which basis the page shows is not
    proven by this table."""
    above = []
    for ln in reversed(lines[max(0, first - 8):first]):
        if _EPS_YEAR_ROW.match(ln):
            break
        above.append(ln)
    heading = " ".join(above)
    if not _STANDALONE.search(heading) or _CONSOLIDATED.search(heading):
        return False
    return any(_CONSOLIDATED_HEADING.search(lines[at])
               and any(_EPS_YEAR_ROW.match(ln) for ln in lines[at + 1:at + 7])
               for at in range(first + 1, min(first + 24, len(lines))))


def _basis_eps_columns(page_texts):
    """({year: basic}, {year: diluted}, page) from the first EPS table of the Basis for Issue Price
    section. A pro forma table, a pre-bonus table, a standalone table with a consolidated one below
    it and any shape not recognised give ({}, {}, None)."""
    texts = dict(page_texts)
    for index, text in page_texts:
        if not _BASIS_HEADING.search(text or ""):
            continue
        lines = [ln for k in range(index, index + 4) for ln in (texts.get(k) or "").split("\n")]
        for start in (n for n, ln in enumerate(lines) if _EPS_WORDS.search(ln)):
            rows, first, last = {}, None, None
            for at in range(start + 1, min(start + 16, len(lines))):
                row = _EPS_YEAR_ROW.match(lines[at])
                if row:
                    year = 2000 + int(row.group(2)) if row.group(2) else int(row.group(1))
                    cells = [_signed(t) for t in _DECIMAL.findall(lines[at][row.start(3):])]
                    rows.setdefault(year, cells)
                    first, last = at if first is None else first, at
                elif rows and _EPS_TABLE_END.search(lines[at]):
                    break
            if len(rows) < 2:
                continue
            header = " ".join(lines[start:first])
            half = _bonus_columns(lines[max(0, first - 6):first])
            if _PRO_FORMA.search(header) or (half is None and _PRE_ISSUE_OF_SHARES.search(header)):
                return {}, {}, None
            if _standalone_beside_consolidated(lines, first):
                return {}, {}, None
            if half:
                if any(len(c) % 2 for c in rows.values()):
                    return {}, {}, None
                rows = {y: c[len(c) // 2:] if half == "second" else c[:len(c) // 2]
                        for y, c in rows.items()}
            cells = list(rows.values())
            if _TWO_EPS_COLUMNS.search(header) and all(len(c) == 2 for c in cells):
                if all((b < 0) == (d < 0) and abs(d) <= abs(b) + _EPS_TOLERANCE for b, d in cells):
                    return ({y: c[0] for y, c in rows.items()},
                            {y: c[1] for y, c in rows.items()}, index)
            elif (_ONE_EPS_COLUMN.search(header) and all(len(c) == 1 for c in cells)
                  and not any(_DILUTED_SUBTABLE.match(ln) for ln in lines[last + 1:last + 8])):
                one = {y: c[0] for y, c in rows.items()}
                return one, dict(one), index
            return {}, {}, None
    return {}, {}, None


def _basis_diluted_eps(page_texts):
    """({year: diluted EPS}, page) from that table, or ({}, None)."""
    _basic, diluted, page = _basis_eps_columns(page_texts)
    return diluted, page


_NOT_APPLICABLE_YEAR = re.compile(
    r"(?:march\s*31|31(?:st)?\s*march|fiscal|FY)\s*,?\s*(20\d\d)[*^#\s)]*\s"
    r"(?:N\s*\.?\s*/?\s*A\b\.?|not\s+applicable)", re.I)


def _not_applicable_years(page_texts, page):
    """Years the Basis for Issue Price section prints as having no per-share figure (the business was
    then a proprietorship or firm with no share capital)."""
    texts = dict(page_texts)
    return {int(m.group(1)) for k in (page, page + 1)
            for ln in (texts.get(k) or "").split("\n") for m in [_NOT_APPLICABLE_YEAR.search(ln)] if m}


def _years_the_table_answers(page_texts, table, page, annual_years, profit):
    """(table, statement years) less the years printed as not applicable. Beside such a predecessor, a
    year whose per-share figure has the opposite sign to that year's profit is another entity's
    figure (the new company's first weeks) and is left out too."""
    absent = _not_applicable_years(page_texts, page)
    if not absent or not annual_years:
        return table, annual_years
    wrong = {y for y, v in (profit or {}).items() if y in table and table[y] * v < 0}
    years = [y for y in annual_years if int(y) not in absent | wrong]
    latest = max(int(y) for y in annual_years)
    return table, years if latest in years else annual_years


def _proven_years(page_texts, table, page, annual_years):
    """The table's figures for the statement years, when another EPS row of the document prints them
    side by side; {} otherwise. Full years only."""
    if not table:
        return {}
    years = sorted((int(y) for y in annual_years or table), reverse=True)
    # With no statement header to name the years, only a whole three-year table is taken.
    if (not annual_years and len(years) != 3) or any(y not in table for y in years):
        return {}
    values = [table[y] for y in years]
    skip = {page, page + 1, page + 2, page + 3}
    if _row_elsewhere(page_texts, values, skip) or _row_elsewhere(page_texts, values[::-1], skip):
        return {y: table[y] for y in years}
    return {}


def prove_diluted_eps(page_texts, annual_years, profit=None):
    """({year: diluted EPS}, page) from the Basis for Issue Price table, proven by a second row."""
    table, page = _basis_diluted_eps(page_texts)
    if table:
        table, annual_years = _years_the_table_answers(page_texts, table, page, annual_years, profit)
    proven = _proven_years(page_texts, table, page, annual_years)
    return (proven, page) if proven else ({}, None)


_STATEMENT_PAGE = re.compile(r"(?:statement|information)\s+of\s+profit\s*(?:and|&)\s*loss", re.I)


def _statement_contradicts(page_texts, values, skip):
    """True when the profit and loss statement's basic EPS rows print other figures and none of them
    prints these: the filing's own statement disagrees, so neither is shown. A pre-bonus row above
    the adjusted one that agrees is not a disagreement."""
    n, differs = len(values), False
    for index, text in page_texts:
        if index in skip or not _STATEMENT_PAGE.search(text or ""):
            continue
        for ln in (text or "").split("\n"):
            if not re.search(r"\bbasic\b", ln, re.I):
                continue
            row = [_signed(t) for t in _DECIMAL.findall(ln)]
            if len(row) < n:
                continue
            if any(all(abs(a - b) <= _EPS_TOLERANCE for a, b in zip(row[at:], wanted))
                   for wanted in (values, values[::-1]) for at in range(len(row) - n + 1)):
                return False
            differs = True
    return differs


def prove_basis_basic_eps(page_texts, annual_years, profit=None):
    """({year: basic EPS}, page) for a document whose profit and loss reader found no EPS row: the
    Basis for Issue Price table, proven by a second row and not contradicted by a statement."""
    table, _diluted, page = _basis_eps_columns(page_texts)
    if table:
        table, annual_years = _years_the_table_answers(page_texts, table, page, annual_years, profit)
    proven = _proven_years(page_texts, table, page, annual_years)
    if not proven:
        return {}, None
    values = [proven[y] for y in sorted(proven, reverse=True)]
    if _statement_contradicts(page_texts, values, {page, page + 1, page + 2, page + 3}):
        return {}, None
    return proven, page


# The issue's own P/E on one year, a row of the Basis for Issue Price P/E table. A line that starts
# with a company name, "Industry" or "Weighted Average" is someone else's figure and never matches.
_OWN_PE_ROW = re.compile(
    r"^\W*P\s*/\s*E\s+ratio\s+based\s+on\s+(?:the\s+)?(?:basic\s*(?:&|and)\s*)?diluted\s+EPS\s*,?\s*"
    r"(?:as\s+restated\s*,?\s*)?(?:for\s+FY\s*(?P<fy>20\d\d)(?:\s*-\s*(?P<short>\d\d))?"
    r"|as\s+on\s+March\s*31\s*,?\s*(?P<asof>20\d\d))\s+(?P<pe>\d+\.\d\d(?:\s+\d+\.\d\d)?)\s*$", re.I)
_CURRENCY = r"(?:rs\.?|inr|\u20b9|`)?\s*"
_ONE_PRICE = re.compile(r"issue\s+price\s*(?:of\s*)?" + _CURRENCY + r"(\d+(?:\.\d+)?)\s*(?:/\s*-)?\s*per", re.I)
_FLOOR_AND_CAP = re.compile(
    r"price\s+of\s+" + _CURRENCY + r"(\d+(?:\.\d+)?)\s+of\s+" + _CURRENCY + r"(\d+(?:\.\d+)?)", re.I)


# Any year row of a Basis for Issue Price table, as widely as filings label one ("Financial Year
# ending March 31, 2026"). Wider than _EPS_YEAR_ROW on purpose: a figure found here is used only when
# the printed P/E proves it.
_PROVABLE_YEAR_ROW = re.compile(
    r"^\s*(?:\d{1,2}[.)]?\s+)?(?:(?:for\s+the\s+)?(?:(?:financial\s+|fiscal\s+)?year|period)"
    r"(?:\s+end(?:ed|ing))?(?:\s+on)?\s*,?\s*)?"
    r"(?:(?:march\s*31|31(?:st)?\s*march)\s*,?\s*|fiscal\s*|FY\s*)?"
    r"(20\d\d)(?:\s*-\s*(\d\d))?(?:\s*\([A-Za-z ]+\))?[*^#\s)]*\s(\(\s*-?[\d,]*\.\d+\s*\)|-?[\d,]*\.\d+)", re.I)


def _printed_pe(lines, at, printed):
    """[(price, P/E)] for the figures on the P/E row, with the price or price band from the heading
    just above it; [] when that heading names no price."""
    heading = " ".join(lines[max(0, at - 12):at])
    band = _FLOOR_AND_CAP.search(heading)
    if band and re.search(r"\bfloor\b", heading, re.I) and re.search(r"\bcap\b", heading, re.I):
        floor, cap = float(band.group(1)), float(band.group(2))
        return [(floor, printed[0]), (cap, printed[1])] if len(printed) == 2 and floor < cap else []
    one = _ONE_PRICE.search(heading)
    # Two figures under one price are two share counts; they must agree.
    return [(float(one.group(1)), printed[0])] if one and len(set(printed)) == 1 else []


def _gives_pe(eps, price, pe):
    """True when price / EPS prints as this P/E, allowing for both being rounded to two places."""
    return eps > 0.005 and price / (eps + 0.005) - 0.005 <= pe <= price / (eps - 0.005) + 0.005


_STUB_EPS_ROW = re.compile(
    r"\bmonths?\s+(?:period\s+)?ended\s+(?:on\s+)?(June|September|December)\s+(?:30|31)(?:st|th)?\s*,?\s*(20\d\d)"
    r"[^\d%]*?(\(\s*[\d,]*\.\d+\s*\)|-?[\d,]*\.\d+)\s*$", re.I)


def prove_part_period_eps(page_texts, period_end, latest_eps):
    """Basic and diluted EPS of the part period ending `period_end`, or None. Taken only from the one
    combined "Basic & Diluted" table of the Basis for Issue Price section, and only when a profit and
    loss statement prints it immediately before the proven latest full year's figure."""
    table, diluted, page = _basis_eps_columns(page_texts)
    if latest_eps is None:
        return None
    texts = dict(page_texts)
    if not page:
        page = next((i for i, t in page_texts if _BASIS_HEADING.search(t or "")), None)
    if page is None:
        return None
    lines = [ln for k in range(page, page + 2) for ln in (texts.get(k) or "").split("\n")]
    found = set()
    for at, ln in enumerate(lines):
        row = _STUB_EPS_ROW.search(ln)
        above = lines[max(0, at - 10):at]
        if not row or not any(_EPS_YEAR_ROW.match(a) for a in above):
            continue
        # The nearest table title above must be the EPS one: NAV and return tables list periods too.
        titles = [a for a in above if _EPS_WORDS.search(a) or _EPS_TABLE_END.search(a)]
        if not titles or _EPS_TABLE_END.search(titles[-1]) or not any(_ONE_EPS_COLUMN.search(a) for a in above):
            continue
        month = {"june": "06-30", "september": "09-30", "december": "12-31"}[row.group(1).lower()]
        if "%s-%s" % (row.group(2), month) == period_end:
            found.add(_signed(row.group(3)))
    if len(found) != 1:
        return None
    value = found.pop()
    for _index, text in page_texts:
        if not _STATEMENT_PAGE.search(text or ""):
            continue
        rows = (text or "").split("\n")
        for at, ln in enumerate(rows):
            if not any(re.search(r"\bbasic\b", a, re.I) for a in rows[max(0, at - 2):at + 1]):
                continue
            cells = [_signed(t) for t in _DECIMAL.findall(ln)]
            if any(abs(a - value) <= _EPS_TOLERANCE and abs(b - latest_eps) <= _EPS_TOLERANCE
                   for a, b in zip(cells, cells[1:])):
                return value
    return None


def prove_diluted_eps_by_pe(page_texts, annual_years, price_cap=None):
    """({latest year: diluted EPS}, page) when the Basis for Issue Price section prints one EPS figure
    for that year and the filing's own P/E on the issue price gives it back; ({}, None) otherwise."""
    if not annual_years:
        return {}, None
    latest = max(int(y) for y in annual_years)
    texts = dict(page_texts)
    for index, text in page_texts:
        if not _BASIS_HEADING.search(text or ""):
            continue
        lines = [ln for k in range(index, index + 4) for ln in (texts.get(k) or "").split("\n")]
        proofs = []
        for at, ln in enumerate(lines):
            row = _OWN_PE_ROW.match(ln)
            if not row:
                continue
            year = 2000 + int(row.group("short")) if row.group("short") else int(row.group("fy") or row.group("asof"))
            if year == latest:
                proofs.append(_printed_pe(lines, at, [float(v) for v in row.group("pe").split()]))
        if len(proofs) != 1 or not proofs[0]:
            continue
        pairs = proofs[0]
        if price_cap and abs(pairs[-1][0] - price_cap) > 0.005:
            return {}, None
        section = " ".join(lines)
        if _PRO_FORMA.search(section) or (_PRE_ISSUE_OF_SHARES.search(section)
                                          and not _POST_ISSUE_OF_SHARES.search(section)):
            return {}, None
        figures = set()
        for start in (n for n, ln in enumerate(lines) if _EPS_WORDS.search(ln)):
            for ln in lines[start + 1:start + 16]:
                row = _PROVABLE_YEAR_ROW.match(ln)
                if row and (2000 + int(row.group(2)) if row.group(2) else int(row.group(1))) == latest:
                    figures.update(_signed(t) for t in _DECIMAL.findall(ln[row.start(3):]))
                elif _EPS_TABLE_END.search(ln):
                    break
        # The P/E says which figure the filer divided by, not that it is the diluted, consolidated,
        # post-bonus one. So every latest-year EPS figure the section prints must be that one.
        eps = figures.pop() if len(figures) == 1 else None
        if eps is None or not all(_gives_pe(eps, price, pe) for price, pe in pairs):
            return {}, None
        return {latest: eps}, index
    return {}, None


def _too_small_for_profit(net_worth, profit):
    """A net worth under half of a year's profit is another entity's or another table's figure
    (LCC Projects p221 "Net worth 11.53" beside a profit of 2,864)."""
    return any(p > 0 and net_worth[y] < p / 2 for y, p in (profit or {}).items() if y in net_worth)


_ELIGIBILITY_PAGE = (re.compile(r"net\s+tangible\s+assets", re.I), re.compile(r"operating\s+profit", re.I))
_ADJUSTED_FIGURES = re.compile(r"\badjusted\b", re.I)


def _is_eligibility_calculation(text):
    """A SEBI ICDR eligibility page (net tangible assets, average operating profit, net worth) whose
    figures are adjusted for that test, away from the balance sheet's (Appl Containers p487:
    acquisition adjustment removed). One that prints the restated figures as they are is read
    (Oswal Cables p455)."""
    return all(rx.search(text or "") for rx in (*_ELIGIBILITY_PAGE, _ADJUSTED_FIGURES))


_TOTAL_EQUITY_ROW = re.compile(r"^\s*total\s+equity(?!\s+and\b)(?:\s*\([^)\d]{1,12}\))?(?=\s+[\d(\u20b9-])", re.I)


def _is_balance_sheet_total_equity(page_texts, series):
    """True when a "Total Equity" row prints every year of the series: the figure is the issuer's own
    balance sheet, however small beside a year's profit (Appl Containers: equity 2,453.46 after a
    common control combination, profit 5,191.53)."""
    for _i, text in page_texts:
        for ln in (text or "").split("\n"):
            m = _TOTAL_EQUITY_ROW.search(ln)
            if not m:
                continue
            values = money_values(ln[m.end():])
            if all(any(abs(v - x) < 0.005 for v in values) for x in series.values()):
                return True
    return False


def _net_worth_contradicted(page_texts, series):
    """True when a table with a part period before the same years prints the newest year's figure with
    a different figure for the year before: two tables disagree, so neither is proven (Appl
    Containers: "9,670.22 9,347.79 2,453.46" in the KPI table, "9,347.79 8,757.26" in a later
    calculation). Only that shape is compared; a peer table's columns are other companies."""
    years = sorted(series, reverse=True)
    if len(years) < 2:
        return False
    newest, before = series[years[0]], series[years[1]]
    label = next(rx for rx, key in OTHER_METRICS if key == "netWorth")
    for _i, text in page_texts:
        for ln in (text or "").split("\n"):
            m = label.search(ln)
            if not m or not _is_clean_data_row(ln, m.end()):
                continue
            values = money_values(re.sub(r"\(\d{1,2}\)", " ", ln[m.end():]))
            if (len(values) == len(years) + 1 and abs(values[1] - newest) < 0.005
                    and abs(values[2] - before) > 0.01 * abs(before)):
                return True
    return False


# The label often wraps before "Operations" (GSP Crop p98). "Continuing and discontinued" is the total.
_SEGMENT_PROFIT = re.compile(r"\b(?:dis)?continu(?:ing|ed)\b(?!\s+and\b)", re.I)


# Anchored at the start of the line (after an optional list marker): an EPS row or
# heading may itself say "weighted average number of shares" and is still EPS.
_SHARE_COUNT_HEADING = re.compile(
    r"^\W*(?:\(?\w{1,3}[).]\s*)?(?:total\s+)?(?:the\s+)?"
    r"(?:weighted\s+average\s+(?:number|no\.)"
    r"|(?:number|no\.)\s+of\s+(?:weighted\s+average\s+)?(?:equity\s+)?shares)", re.I)
# "Basic weighted average number of shares 45,000": a count row that opens with Basic/Diluted. Only a row
# carrying figures counts, so a formula line ("Diluted Weighted average number of ... shares") opens no block.
_BASIC_SHARE_COUNT_ROW = re.compile(
    r"^\W*(?:\(?\w{1,3}[).]\s*)?(?:basic|diluted)(?:\s*(?:and|&)\s*diluted)?\W{0,4}"
    r"(?:weighted\s+average\s+(?:number|no\.)"
    r"|(?:number|no\.)\s+of\s+(?:weighted\s+average\s+)?(?:equity\s+)?shares)", re.I)
_PER_SHARE_HEADING = re.compile(
    r"per\s+(?:equity\s+)?share|\bEPS\b|earnings?\s+per", re.I)

# No share earns a lakh of rupees: the Chittorgarh reader and the shared page
# check use the same ceiling. A bigger figure on an "EPS" row is a share count.
EPS_ABS_MAX = 100000


def _share_count_lines(lines):
    """Indexes of the lines that sit under a "Number of shares ..." heading. Their
    "Basic" / "Diluted" rows count shares, they are not earnings per share. The
    block ends at the next per-share (EPS) heading. A heading that carries its
    own figures is a data row and opens no block."""
    inside, out = False, set()
    for i, ln in enumerate(lines):
        if _SHARE_COUNT_HEADING.search(ln):
            out.add(i)
            if not money_values(ln):
                inside = True
            continue
        if _BASIC_SHARE_COUNT_ROW.search(ln) and money_values(ln):
            out.add(i)
            continue
        if inside and _PER_SHARE_HEADING.search(ln):
            inside = False
        if inside:
            out.add(i)
    return out


_SHARE_UNIT_RX = re.compile(r"\(\s*(?:(?:number|no\.)\s+)?(?:of\s+shares\s+)?in\s+(thousands?|lakhs?|lacs?|millions?|crores?)\s*\)"
                            r"|\bin\s+(thousands?|lakhs?|lacs?|millions?|crores?)\s*\)", re.I)
_SHARE_UNIT = {"thousand": 1e3, "lakh": 1e5, "lac": 1e5, "million": 1e6, "crore": 1e7}
# A count this small without a stated unit is a unit we did not read, not a company's shares.
_MIN_SHARE_COUNT = 10_000


def _weighted_shares(lines, share_count, align):
    """{year: shares} from the basic row under the "Number of shares" heading, in shares; {} when the
    statement does not print it or the unit of a small figure is unknown."""
    scale = 1
    for i in sorted(share_count):
        ln = lines[i]
        unit = _SHARE_UNIT_RX.search(ln)
        if unit:
            scale = _SHARE_UNIT[(unit.group(1) or unit.group(2)).lower().rstrip("s")]
        if re.search(r"dilut", ln, re.I) and not re.search(r"basic", ln, re.I):
            continue
        mapped = align(_rejoin_split_initial(ln))
        if not mapped or not all(v > 0 for v in mapped.values()):
            continue
        if all(v * scale >= _MIN_SHARE_COUNT for v in mapped.values()):
            return {y: v * scale for y, v in mapped.items()}
    return {}


_TOTAL_REVENUE = re.compile(r"^\s*(?:[IVX]+\s+)?total\s+revenue\b(?!\s+from)", re.I)
_OTHER_INCOME = re.compile(r"^\s*(?:[IVX]+\s+|\(?[a-z]\)\s*)?other\s+income\b", re.I)


def _total_revenue_row(lines, align, revenue):
    """A statement under accounting standards prints total income as "Total revenue". It is taken only
    when the row above is other income and revenue plus other income adds up to it in every year."""
    rows = [_rejoin_split_initial(x) for x in lines if x.strip()]
    for above, line in zip(rows, rows[1:]):
        if not (_TOTAL_REVENUE.match(line) and _OTHER_INCOME.match(above)):
            continue
        total, other = align(line), align(above)
        if total and other and all(
                y in other and y in revenue and abs(revenue[y] + other[y] - v) <= 0.02 for y, v in total.items()):
            return total, line.strip()
    return None


def _finish_pnl_page(text, lines, column_fy, annual_years, is_kpi_table):
    align = _align_factory(column_fy, annual_years)

    metrics = {}
    quotes = {}
    share_count = _share_count_lines(lines)
    for i, raw_ln in enumerate(lines):
        ln = _rejoin_split_initial(raw_ln)
        if _DAY_COUNT.search(ln):
            continue
        for rx, key in PNL_METRICS:
            if (key in metrics or (key == "eps" and i in share_count)
                    or (rx.search(ln) and _in_comparison_table(lines, i))):
                continue
            if rx.search(ln):
                if key != "eps" and _NOT_THE_METRIC_ROW.search(ln):
                    break
                if key == "profit" and re.search(r"\bbefore\b", ln, re.I):
                    break
                if key == "profit" and _SEGMENT_PROFIT.search(ln):
                    # Item 46 round 2: a statement with discontinued operations
                    # prints "Profit for the period/year from continuing
                    # operations" ABOVE the total "Profit for the period/year
                    # (A)" (NSE RHP p87); the segment line is not the PAT.
                    break
                mapped = align(ln)
                if mapped and key == "eps" and any(abs(v) >= EPS_ABS_MAX for v in mapped.values()):
                    break
                if mapped:
                    metrics[key] = mapped
                    quotes[key] = raw_ln.strip()
                break
    if "totalIncome" not in metrics and "revenue" in metrics:
        row = _total_revenue_row(lines, align, metrics["revenue"])
        if row:
            metrics["totalIncome"], quotes["totalIncome"] = row
    if not metrics:
        return None
    weighted_shares = _weighted_shares(lines, share_count, align)
    unit, phrase = detect_unit_detail(text)
    return {
        "unit": unit or "lakhs",
        "unitStated": unit is not None,
        "unitPhrase": phrase,
        "years": annual_years,
        "metrics": metrics,
        "quotes": quotes,
        "align": align,
        "score": len(metrics),
        "weightedShares": weighted_shares,
        "isKpiTable": is_kpi_table,
        # Leading part-period columns the header names (part_period_pnl.py reads them).
        "partColumns": column_fy.index(annual_years[0]) if annual_years and annual_years[0] in column_fy else 0,
    }


# --------------------------------------------------------------------------- #
# W-33 plausibility gate. Column mis-alignment and number-token damage produce
# values that are individually well-formed and arithmetically absurd (PAT larger
# than revenue, a 3,970x year-on-year jump, EPS of 95 on a PAT of 5.8). Every
# check below is NAMED, runs on the parsed series, and REJECTS the offending
# metric — the extractor then emits null with the failing check's reason instead
# of a wrong number.
# --------------------------------------------------------------------------- #
YOY_MIN, YOY_MAX = 0.2, 5.0
# W-148: the mainboard band above is a mis-parse detector (a dropped leading
# digit shows up as a 3,970x step), but on an SME issuer it fires on REAL
# growth: the W-146 matrix rejected Horizon Reclaim's PAT (9.93x) and Vahh
# Chemicals' PAT (7.49x) — genuine figures from small bases, on 2 of 3 filings.
# An SME issuer's series legitimately moves a long way in one year, so its band
# is much wider; the mis-parse signal it gives up is recovered by the
# internal-consistency escape below.
SME_YOY_MIN, SME_YOY_MAX = 0.05, 20.0
# W-148 round 3: the internal-consistency spare below has to have a MAGNITUDE
# ceiling. Round 2 spared ANY out-of-band step whose year held together, so a
# uniformly-scaled mis-read (revenue 1 -> 1000, EBITDA 0.5 -> 500, PAT 0.1 -> 100)
# kept revenue >= EBITDA >= PAT intact at every year and sailed through as
# "consistent". Beyond the OUTER band a step is rejected whatever the ordering
# says — no real issuer's published series moves that far in one year.
HARD_YOY_MIN, HARD_YOY_MAX = 0.1, 10.0
SME_HARD_YOY_MIN, SME_HARD_YOY_MAX = 0.02, 50.0


def yoy_bounds(segment):
    return (SME_YOY_MIN, SME_YOY_MAX) if segment == "SME" else (YOY_MIN, YOY_MAX)


def yoy_hard_bounds(segment):
    """The outer band the internal-consistency spare may never reach past."""
    return ((SME_HARD_YOY_MIN, SME_HARD_YOY_MAX) if segment == "SME"
            else (HARD_YOY_MIN, HARD_YOY_MAX))


def _series_internally_consistent(metrics, year):
    """True when this year's figures hold together: revenue >= EBITDA >= PAT for
    a profitable year, and PAT's sign agrees with EBITDA's.

    A dropped or gained leading digit breaks that ordering (a PAT read 10x too
    large lands above EBITDA, or above revenue); a genuinely explosive but
    correctly-read year does not. So a year that is internally consistent is
    never rejected on the strength of its year-on-year step alone."""
    rev = (metrics.get("revenue") or {}).get(year)
    ebitda = (metrics.get("ebitda") or {}).get(year)
    pat = (metrics.get("profit") or {}).get(year)
    if pat is None or (rev is None and ebitda is None):
        return False
    if rev is not None and pat > rev * 1.0001:
        return False
    if ebitda is not None:
        if pat > 0 and ebitda < pat * 0.99:
            return False
        if pat > 0 and ebitda < 0:
            return False
    if rev is not None and ebitda is not None and ebitda > rev * 1.0001:
        return False
    return True


def _shared_years(a, b):
    return sorted(set(a) & set(b), reverse=True)


def check_pat_not_above_revenue(metrics):
    """Profit after tax can never exceed revenue from operations."""
    rev, pat = metrics.get("revenue") or {}, metrics.get("profit") or {}
    years = _shared_years(rev, pat)
    if not years:
        return True, "not applicable (revenue or PAT missing)", []
    bad = [y for y in years if pat[y] > rev[y] * 1.0001]
    if bad:
        return (False,
                "PAT above revenue in %s (%s)" % (
                    bad, ", ".join("%s: %s > %s" % (y, pat[y], rev[y]) for y in bad)),
                ["profit"])
    return True, "PAT <= revenue for %s years" % len(years), []


def check_ebitda_at_least_pat(metrics):
    """For a profitable year EBITDA (pre-interest, pre-tax, pre-depreciation)
    cannot be below PAT."""
    ebitda, pat = metrics.get("ebitda") or {}, metrics.get("profit") or {}
    years = [y for y in _shared_years(ebitda, pat) if pat[y] > 0]
    if not years:
        return True, "not applicable (no profitable year with EBITDA)", []
    bad = [y for y in years if ebitda[y] < pat[y] * 0.99]
    if bad:
        return False, "EBITDA below PAT in %s" % bad, ["ebitda"]
    return True, "EBITDA >= PAT for %s profitable years" % len(years), []


def check_yoy_ratio_within_bounds(metrics, segment="MAINBOARD"):
    """No published annual series moves outside its segment's band in a single
    year without the parse being suspect. A dropped leading digit (13,970.10
    read as 3,970.10) shows up here as a 3,970x step.

    W-148: the band is segment-aware (mainboard 0.2x-5x unchanged, SME
    0.05x-20x), and a step outside even the wider band is NOT rejected when the
    offending year's figures are internally consistent (revenue >= EBITDA >= PAT,
    signs agreeing) — the ordering a mis-parse breaks and real growth does not.
    The detail line names which rule spared or condemned each step."""
    lo, hi = yoy_bounds(segment)
    hard_lo, hard_hi = yoy_hard_bounds(segment)
    failed, details, spared, ok = [], [], [], 0
    for key, series in sorted(metrics.items()):
        years = sorted(series, reverse=True)
        for newer, older in zip(years, years[1:]):
            a, b = series[newer], series[older]
            if a == 0 or b == 0:
                continue
            # A net worth that turns from negative to positive has no meaningful multiple.
            # A bare bracketed footnote mark, "(1)", reads as a small negative whole number: still checked.
            if key == "netWorth" and b < 0 < a and abs(b) >= 0.5 and not (b == int(b) and b > -100):
                continue
            ratio = abs(a) / abs(b)
            if lo <= ratio <= hi:
                ok += 1
                continue
            beyond_ceiling = not (hard_lo <= ratio <= hard_hi)
            if not beyond_ceiling and _series_internally_consistent(metrics, newer):
                spared.append("%s %s/%s = %.2fx (spared: %s figures internally "
                              "consistent)" % (key, newer, older, ratio, newer))
                continue
            failed.append(key)
            details.append("%s %s/%s = %.2fx%s" % (
                key, newer, older, ratio,
                " (hard ceiling %sx..%sx — no consistency spare)" % (hard_lo, hard_hi)
                if beyond_ceiling else ""))
    if failed:
        return False, "%s band %sx..%sx — year-on-year step outside it and not " \
            "internally consistent: %s" % (segment, lo, hi, "; ".join(details)), sorted(set(failed))
    detail = "%s band %sx..%sx — %s steps within band" % (segment, lo, hi, ok)
    if spared:
        detail += "; " + "; ".join(spared)
    return True, detail, []


def check_eps_times_shares_matches_pat(metrics, weighted_shares, tol=0.02, unit=None):
    """EPS x weighted average shares must reproduce PAT (in `unit`; rupees when None). Skipped (not
    failed) when the share count is not available to this document."""
    eps, pat = metrics.get("eps") or {}, metrics.get("profit") or {}
    if not weighted_shares:
        return True, "skipped: weighted share count unavailable", []
    years = _shared_years(eps, pat)
    if not years:
        return True, "not applicable (EPS or PAT missing)", []
    bad = []
    for y in years:
        shares = weighted_shares.get(y) or weighted_shares.get(str(y))
        if not shares or pat[y] == 0:
            continue
        implied = eps[y] * shares / UNIT_TO_RUPEES.get(unit, 1)
        # EPS is printed to two decimals, so a small EPS carries a rounding band of its own.
        rounding = 0.005 * shares / UNIT_TO_RUPEES.get(unit, 1)
        if abs(implied - pat[y]) > tol * abs(pat[y]) + rounding:
            bad.append("%s: EPS %s x %s shares = %.2f vs PAT %s" % (y, eps[y], shares, implied, pat[y]))
    if bad:
        return False, "; ".join(bad), ["eps"]
    return True, "EPS x shares reproduces PAT", []


def check_unit_stated_near_table(unit_stated, unit_phrase, unit_page, table_page):
    """W-35: the magnitude of every parsed number depends on the unit, so the
    unit must come from a statement ON (or adjacent to) the table that was read
    — never from a global first match elsewhere in a 400-page document."""
    if not unit_stated:
        return False, "no explicit unit statement on the parsed table's page", []
    if unit_page is not None and table_page is not None and abs(unit_page - table_page) > 1:
        return False, "unit statement on page %s is not adjacent to the table on page %s" % (
            unit_page, table_page), []
    return True, "read %r from page %s" % (unit_phrase, unit_page), []


# --------------------------------------------------------------------------- #
# W-129. The checks above catch INTERNAL inconsistency (PAT vs revenue, a wild
# year-on-year jump). They caught nothing in the Qualiance International
# production defect (2026-09-04): fiscal_years=[2026] only, revenue 3722.94,
# net worth 30.0, PAT -4.0 (all read as Rs lakhs) — every internal ratio among
# those three numbers happens to be self-consistent, so a document-only check
# has no way to notice they came from the wrong table. The checks below tie
# the parsed numbers to the DOCUMENT'S OWN STRUCTURE (its year header) and, when
# available, to an EXTERNAL anchor (the issue size) that the internal numbers
# cannot conspire to fake.
# --------------------------------------------------------------------------- #
PNL_KEYS = ("revenue", "totalIncome", "profit", "eps")

# Indian IPO norms (SEBI ICDR restated financials cover 3 fiscal years; net
# worth vs. issue size): empirically, on the two real Qualiance shapes, the
# broken read sits at 0.3 Cr net worth against a Rs 45.11 Cr issue (0.67%) and
# the correct read sits at 24.7 Cr (54.8%) — a wide gap. A 1% floor cleanly
# separates a mis-read/wrong-table value from a genuine (if thin) net worth,
# while staying permissive enough for real small-net-worth SME issuers; a 50x
# ceiling guards the opposite mistake (a magnitude read 100x too small, so the
# ratio comes out absurdly large instead of absurdly small).
NET_WORTH_MIN_RATIO = 1.0 / 100
NET_WORTH_MAX_RATIO = 50.0

UNIT_TO_RUPEES = {"thousands": 1_000.0, "lakhs": 100_000.0, "crores": 10_000_000.0,
                  "millions": 1_000_000.0}
ONE_CRORE_RUPEES = 10_000_000.0


# W-133: the five headline metrics a "complete" restated-financials read must
# carry — the DEFECT was precisely one of these (eps/totalIncome) staying None
# while the other three looked fine, yet status still read OK downstream.
STATUS_REQUIRED_KEYS = ("revenue", "profit", "netWorth", "eps", "totalIncome")


def _compute_status(metrics):
    """"OK" only when every headline metric has >= 2 fiscal years of data;
    "PARTIAL" otherwise (missing metric, or a metric with a single year)."""
    for key in STATUS_REQUIRED_KEYS:
        series = metrics.get(key)
        if not series or len(series) < 2:
            return "PARTIAL"
    return "OK"


def _latest_year_value(series):
    """(year, value) for the most recent fiscal year in a {year: value} series,
    or (None, None) when the series is empty."""
    if not series:
        return None, None
    year = max(series)
    return year, series[year]


def _to_rupees(value, unit):
    return value * UNIT_TO_RUPEES.get(unit, UNIT_TO_RUPEES["lakhs"])


def check_min_two_fiscal_years(metrics):
    """A book-built RHP/DRHP/Prospectus restates at least 2 fiscal years for
    its P&L metrics (revenue / total income / profit / EPS). Fewer than 2 is
    almost never a genuine single-year statement — it is the signature of a
    year-header parse failure that pulled one stray column and mislabelled
    everything downstream (the Qualiance pre-W-128 defect: fiscal_years=[2026]
    only). Only the P&L metrics are rejected here; net worth is judged by
    check_net_worth_vs_issue_size below."""
    present = {k: metrics[k] for k in PNL_KEYS if metrics.get(k)}
    if not present:
        return True, "not applicable (no P&L metric present)", []
    years = set()
    for series in present.values():
        years.update(series)
    if len(years) < 2:
        return (False,
                "only %s fiscal year(s) found for P&L metrics (%s) — need >= 2" % (
                    len(years), sorted(years)),
                sorted(present))
    return True, "%s fiscal years found for P&L metrics" % len(years), []


def check_years_from_header_only(metrics, annual_years):
    """Every metric year must be one the header parser actually found. W-128's
    aligner maps every row to the parsed header column-by-column, so this
    should never fire in production today — it is an assertion-style guard
    against a future regression that reintroduces a guessed/unaligned year."""
    if not annual_years:
        return True, "not applicable (no header years to check against)", []
    allowed = set(annual_years)
    offenders, detail = [], []
    for key, series in sorted((metrics or {}).items()):
        stray = sorted(y for y in series if y not in allowed)
        if stray:
            offenders.append(key)
            detail.append("%s: year(s) %s not in parsed header %s" % (
                key, stray, sorted(allowed)))
    if offenders:
        return False, "; ".join(detail), offenders
    return True, "every metric year is in the parsed header %s" % sorted(allowed), []


def check_net_worth_vs_issue_size(metrics, unit, issue_size_rupees):
    """Net worth converted to rupees via the stated unit must sit within a
    sane band around the issue size (see NET_WORTH_MIN_RATIO/MAX_RATIO above).
    `issue_size_rupees=None` (the caller has no issue size to compare against)
    reports `passed: None` — NOT EVALUATED, never a false rejection."""
    if issue_size_rupees is None:
        return None, "skipped: issue size not supplied", []
    year, value = _latest_year_value(metrics.get("netWorth") or {})
    if year is None:
        return True, "not applicable (net worth missing)", []
    rupees = _to_rupees(value, unit)
    lo = issue_size_rupees * NET_WORTH_MIN_RATIO
    hi = issue_size_rupees * NET_WORTH_MAX_RATIO
    if rupees < lo or rupees > hi:
        ratio = rupees / issue_size_rupees if issue_size_rupees else float("inf")
        return (False,
                "net worth %s %s = %.4f Cr vs issue %.2f Cr: ratio %.4f outside "
                "[%.4f, %.1f]" % (value, unit, rupees / ONE_CRORE_RUPEES,
                                  issue_size_rupees / ONE_CRORE_RUPEES, ratio,
                                  NET_WORTH_MIN_RATIO, NET_WORTH_MAX_RATIO),
                ["netWorth"])
    return True, "net worth %.4f Cr is within [%.4f, %.1f]x issue size %.2f Cr" % (
        rupees / ONE_CRORE_RUPEES, NET_WORTH_MIN_RATIO, NET_WORTH_MAX_RATIO,
        issue_size_rupees / ONE_CRORE_RUPEES), []


def check_unit_matches_magnitude(metrics, unit, issue_size_rupees):
    """A latest-year revenue under Rs 1 crore for an issuer raising >= Rs 10
    crore almost always means the table was read at the wrong scale (e.g. a
    lakh/crore/million table misread, or a stray small number picked up
    instead of the real row). Not applicable when the issue size is unknown or
    small enough that a sub-crore revenue is unremarkable."""
    if issue_size_rupees is None or issue_size_rupees < 10 * ONE_CRORE_RUPEES:
        return True, "not applicable (issue size unavailable or below Rs 10 Cr)", []
    year, value = _latest_year_value(metrics.get("revenue") or metrics.get("totalIncome") or {})
    if year is None:
        return True, "not applicable (revenue/total income missing)", []
    rupees = _to_rupees(value, unit)
    if rupees < ONE_CRORE_RUPEES:
        return (False,
                "revenue %s %s = Rs %.4f Cr — below Rs 1 Cr for an issuer raising "
                "Rs %.2f Cr (table likely read at the wrong scale)" % (
                    value, unit, rupees / ONE_CRORE_RUPEES,
                    issue_size_rupees / ONE_CRORE_RUPEES),
                ["revenue"])
    return True, "revenue Rs %.2f Cr is plausible at this magnitude" % (
        rupees / ONE_CRORE_RUPEES), []


# --------------------------------------------------------------------------- #
# W-133. The KPI/summary table (W-128's anchor) frequently omits EPS and/or
# Total income — SME "Key Performance Indicators" tables report only Revenue /
# EBITDA / PAT / Net worth. Those two metrics DO appear on the document's
# restated Statement of Profit and Loss, elsewhere in the same RHP. This fills
# ONLY the metrics the KPI table is missing, from the richest OTHER parsed
# candidate page that carries them — and NEVER overwrites a KPI-table value
# that is already present. Because the two pages are independently parsed
# (their own header, own column alignment), a same-issuer sanity cross-check
# on the metrics both pages DO share (revenue / PAT) guards against silently
# blending in a mis-aligned page: on disagreement > 1%, the P&L-sourced fill is
# rejected outright (the KPI values themselves are never touched).
# --------------------------------------------------------------------------- #
def _in_unit(key, series, from_unit, to_unit):
    """A money series restated in `to_unit`; EPS is rupees per share and never scaled."""
    if key == "eps" or from_unit == to_unit:
        return series
    factor = UNIT_TO_RUPEES[from_unit] / UNIT_TO_RUPEES[to_unit]
    return {y: round(v * factor, 6) for y, v in series.items()}


PNL_FILL_KEYS = ("totalIncome", "eps", "profit")
CROSS_CHECK_KEYS = ("revenue", "profit")


def _fill_missing_from_pnl_page(kpi_metrics, best, candidates):
    """Fill totalIncome/eps from a second candidate page when the KPI table
    lacks them. Returns (metrics, extra_check_tuple_or_None) where
    extra_check_tuple is `(name, passed, detail, offenders)` in the same shape
    `run_plausibility` already expects from its own named checks."""
    missing = [k for k in PNL_FILL_KEYS if k not in kpi_metrics]
    if not missing:
        return kpi_metrics, None

    others = [c for c in candidates
              if c is not best and any(k in c["metrics"] for k in missing)]
    if not others:
        return kpi_metrics, None
    pnl = max(others, key=lambda c: (c["score"], len(c["years"])))

    # Each table is in its own page's unit; compare and fill in the chosen one.
    other = {k: (_in_unit(k, v, pnl["unit"], best["unit"]) if pnl["unitStated"] else v)
             for k, v in pnl["metrics"].items()}
    a = {k: v for k, v in kpi_metrics.items() if k in CROSS_CHECK_KEYS}
    b = {k: v for k, v in other.items() if k in CROSS_CHECK_KEYS}
    agree_ok, agree_detail, _agree_offenders = check_cross_document_agreement(
        a, b, tol=0.01, label_a="KPI table", label_b="restated P&L page")

    # A KPI table that lacks PAT takes it only from a page whose revenue matches (Glass Wall): an
    # unmatched page may be a subsidiary's.
    contributed = [k for k in missing if k in pnl["metrics"] and (k != "profit" or agree_ok)]
    if agree_ok is False:
        # MINOR-2: `contributed` (totalIncome/eps) never made it into
        # `kpi_metrics` — they are the candidate fill keys, not keys actually
        # present. Naming them as offenders makes `run_plausibility` record a
        # "rejected" entry for a metric that was never in `metrics` at all.
        # Offenders must be restricted to keys actually present in `metrics`.
        offenders = [k for k in contributed if k in kpi_metrics]
        return kpi_metrics, ("kpi_vs_pnl_agreement", False, agree_detail, offenders)

    merged = dict(kpi_metrics)
    for k in contributed:
        merged[k] = other[k]
    if a and b:
        return merged, ("kpi_vs_pnl_agreement", True, agree_detail, [])
    # MINOR-1: nothing was actually cross-checked (no overlapping revenue/PAT
    # between the two pages) — per run_plausibility's own convention, an
    # unevaluated check reports passed=None, never a rubber-stamped True.
    return merged, ("kpi_vs_pnl_agreement", None,
                    "no overlapping revenue/PAT to cross-check", [])


def check_cross_document_agreement(a, b, tol=0.01, label_a="doc A", label_b="doc B"):
    """Agreement between the same metric series read from two documents (the
    price band advertisement's KPI table and the RHP's restated summary). Both
    are published by the same issuer on the same day, so a disagreement means one
    of the two was mis-parsed and NEITHER may be written."""
    a = a or {}
    b = b or {}
    compared, bad = 0, []
    for key in sorted(set(a) & set(b)):
        sa, sb = a[key] or {}, b[key] or {}
        for y in _shared_years(sa, sb):
            va, vb = float(sa[y]), float(sb[y])
            denom = max(abs(va), abs(vb), 1e-9)
            compared += 1
            if abs(va - vb) / denom > tol:
                bad.append("%s %s: %s (%s) vs %s (%s)" % (key, y, va, label_a, vb, label_b))
    if not compared:
        return True, "no overlapping metric/year between the two documents", []
    if bad:
        return False, "; ".join(bad), sorted({x.split()[0] for x in bad})
    return True, "%s values agree within %.1f%%" % (compared, tol * 100), []


def run_plausibility(metrics, unit_stated, unit_phrase, unit_page, table_page,
                     weighted_shares=None, annual_years=None, unit=None,
                     issue_size_rupees=None, extra_checks=None, segment="MAINBOARD"):
    """Run every named check; return (checks, surviving metrics, rejected).

    `annual_years`/`unit`/`issue_size_rupees` back the W-129 checks. A check
    may report `passed=None` (not evaluated, e.g. no issue size supplied) —
    that is NEVER treated as a failure; only `passed is False` rejects.
    `extra_checks` (W-133) is an optional list of pre-computed
    `(name, passed, detail, offenders)` tuples — the same shape every named
    check below produces — folded in alongside them (e.g. the
    `kpi_vs_pnl_agreement` cross-check between the KPI table and a second
    restated-P&L page)."""
    results = [
        ("pat_not_above_revenue",) + check_pat_not_above_revenue(metrics),
        ("ebitda_at_least_pat",) + check_ebitda_at_least_pat(metrics),
        ("yoy_ratio_within_bounds",) + check_yoy_ratio_within_bounds(metrics, segment),
        # D62: within 5%.
        ("eps_times_shares_matches_pat",) + check_eps_times_shares_matches_pat(
            metrics, weighted_shares, tol=0.05, unit=unit),
        ("min_two_fiscal_years",) + check_min_two_fiscal_years(metrics),
        ("years_from_header_only",) + check_years_from_header_only(
            metrics, annual_years),
        ("net_worth_vs_issue_size",) + check_net_worth_vs_issue_size(
            metrics, unit, issue_size_rupees),
        ("unit_matches_magnitude",) + check_unit_matches_magnitude(
            metrics, unit, issue_size_rupees),
        ("unit_stated_near_table",) + check_unit_stated_near_table(
            unit_stated, unit_phrase, unit_page, table_page),
    ]
    # W-133: `unit_stated_near_table` is looked up BY NAME (not by trailing
    # position) for the document-wide gate below — `extra_checks` appends
    # AFTER it, so `results[-1]` would silently pick up the wrong check (and,
    # with the last check's `passed=False`, wrongly nuke every metric).
    unit_check_idx = next(i for i, r in enumerate(results) if r[0] == "unit_stated_near_table")
    if extra_checks:
        results.extend(extra_checks)
    checks, rejected = [], {}
    for name, passed, detail, offenders in results:
        checks.append({
            "name": name,
            "passed": (bool(passed) if passed is not None else None),
            "detail": detail,
        })
        if passed is False:
            for key in offenders:
                rejected.setdefault(key, "%s: %s" % (name, detail))
    # The unit gate is document-wide: with no trustworthy unit NO magnitude may be
    # written, so every metric is rejected, not just one.
    unit_check = results[unit_check_idx]
    if not unit_check[1]:
        for key in list(metrics):
            rejected.setdefault(key, "unit_stated_near_table: %s" % unit_check[2])
    kept = {k: v for k, v in metrics.items() if k not in rejected}
    return checks, kept, rejected


# A statement's own title line: "STANDALONE FINANCIAL STATEMENT OF PROFIT & LOSS", "Notes forming part of
# the Restated Consolidated Financial Statements".
_STATEMENT_TITLE = re.compile(
    r"^\W*(?:notes?\s+(?:forming\s+(?:an?\s+)?(?:integral\s+)?part\s+of|to)\s+(?:the\s+)?)?(?:restated\s+)?"
    r"(?:(standalone|consolidated)\s+(?:restated\s+)?(?:financial|statement|summary|balance\s+sheet|profit)"
    r"|statements?\s+of\s+(?:restated\s+)?(standalone|consolidated))", re.I)
_TITLE_LINE = 100


def _statement_bases(text):
    """The bases ('standalone', 'consolidated') the statement titles on a page name. A line starting in
    lower case is wrapped prose ("standalone financial statements of our Company ..."), not a title."""
    return {(m.group(1) or m.group(2)).lower()
            for m in (_STATEMENT_TITLE.match(ln) for ln in (text or "").split("\n") if len(ln) <= _TITLE_LINE)
            if m and not re.sub(r"^[^A-Za-z]+", "", m.group(0))[:1].islower()}


def _without_standalone_statements(page_texts):
    """`page_texts` with every standalone statement page emptied, when the document also prints a
    consolidated profit and loss statement: the company's figures are then the group's, and a figure
    the consolidated pages do not give stays blank."""
    bases = {i: _statement_bases(t) for i, t in page_texts}
    if not any("consolidated" in bases[i] and _parse_pnl_page(t) for i, t in page_texts):
        return page_texts
    return [(i, "" if bases[i] == {"standalone"} else t) for i, t in page_texts]


_TOP_OF_PAGE = 15
_TABLE_UNIT_LINE = re.compile(r"\b(?:lakhs?|lacs?|millions?|crores?)\b", re.I)


def _column_header(text):
    """The column titles of a KPI table: the lines above its revenue row, up from the last one that
    carries a figure (a section sub-heading below them is dropped) to the unit line."""
    lines = [ln.strip() for ln in (text or "").split("\n")]
    end = next((i for i, ln in enumerate(lines)
                if re.search(r"revenue\s+from\s+operations|total\s+income", ln, re.I)), 0)
    while end and not re.search(r"\d", lines[end - 1]):
        end -= 1
    start = end
    while start and end - start < 8 and not _TABLE_UNIT_LINE.search(lines[start - 1]):
        start -= 1
    return lines[start:end]


def _fill_profit_from_continuation(result, best, texts):
    """A KPI table that runs onto the next page repeats its column titles there but not its revenue
    row, so that page is not read on its own (Nexa Defence p221). Its PAT row is read with the first
    page's columns, only when the titles repeat line for line."""
    if not best.get("isKpiTable") or "profit" in result["metrics"]:
        return
    header = _column_header(texts.get(best["page"]))
    index = best["page"] + 1
    lines = [ln.strip() for ln in (texts.get(index) or "").split("\n")]
    at = next((i for i in range(min(_TOP_OF_PAGE, len(lines))) if lines[i:i + len(header)] == header), None)
    if len(header) < 2 or at is None:
        return
    rx = next(pattern for pattern, key in PNL_METRICS if key == "profit")
    for ln in lines[at + len(header):]:
        if not rx.search(ln) or _NOT_THE_METRIC_ROW.search(ln) or _SEGMENT_PROFIT.search(ln):
            continue
        if re.search(r"\bbefore\b", ln, re.I):
            continue
        mapped = best["align"](ln)
        if mapped:
            result["metrics"]["profit"] = mapped
            result["metricPages"]["profit"] = index
            result["metricQuotes"]["profit"] = ln
            # (page, page whose column titles it repeats): part_period_pnl.py reads its stub column.
            result["continuedPage"] = (index, best["page"])
            return


def extract_from_texts(page_texts, issue_size_rupees=None, segment="MAINBOARD"):
    """Pure core: given [(page_index, text)], return the extracted financials.

    Separated from PDF I/O so it can be unit-tested offline on captured page text.
    Always returns `metricsFound` + `lowConfidence` so the Node consumer can flag
    "extractor produced nothing" rather than persist silently-empty financials.
    """
    result = {
        # W-129 review: this "lakhs" default is a column-alignment safety net,
        # not a claim the unit is known — `unitStated` stays False alongside
        # it. `net_worth_vs_issue_size` / `unit_matches_magnitude` may run
        # their ratio math against this guessed unit before the unit is known
        # to be untrustworthy, but that verdict is moot either way:
        # `check_unit_stated_near_table`'s document-wide gate (last in
        # run_plausibility) rejects EVERY metric whenever `unitStated` is
        # False, so a metric never survives to the caller on an unstated unit
        # regardless of what the magnitude checks concluded about it.
        "unit": "lakhs", "unitStated": False, "unitPage": None, "unitPhrase": None,
        "annualYears": [], "metrics": {}, "pages": 0,
        "metricsFound": 0, "lowConfidence": True, "checks": [], "rejected": {},
        "status": "PARTIAL",
    }

    # A subsidiary's or group company's table carries the same labels: it is emptied before any read.
    page_texts = _without_standalone_statements(without_other_companies(page_texts))

    # 1. Parse EVERY candidate P&L page; keep the richest (most metrics, then most
    #    annual columns). This skips summary/index pages that carry the title but no
    #    data rows, and reads the unit from the chosen DATA page (issue #67).
    candidates = []
    for idx, text in page_texts:
        parsed = _parse_pnl_page(text)
        if parsed:
            parsed["page"] = idx
            candidates.append(parsed)
    if not candidates:
        return result
    # A page that states its own unit and carries more annual columns is a better
    # read of the same statement than a garbled annexure page (W-33/W-35).
    # W-133: when a KPI-table page exists, it is the CANONICAL source (a
    # restated P&L page elsewhere in the same document only ever fills the
    # KPI table's gaps below) — never let a richer P&L page outscore and
    # displace it outright. The `unitStated` gate here matters: "key
    # performance indicators" can appear as an incidental prose mention on an
    # unrelated notes/definitions page (no data table, no stated unit) that
    # would otherwise hijack this pool from the genuine KPI table.
    kpi_candidates = [c for c in candidates if c.get("isKpiTable") and c["unitStated"]]
    best_pool = kpi_candidates or candidates
    best = max(best_pool, key=lambda c: (c["score"], len(c["years"]), c["unitStated"]))

    result["unit"] = best["unit"]
    result["unitStated"] = best["unitStated"]
    result["unitPhrase"] = best["unitPhrase"]
    result["unitPage"] = best["page"] if best["unitStated"] else None
    result["pnlPage"] = best["page"]
    result["annualYears"] = best["years"]
    result["metrics"] = dict(best["metrics"])
    # The page and the printed row each series was read from.
    result["metricPages"] = {k: best["page"] for k in best["metrics"]}
    result["metricQuotes"] = dict(best["quotes"])
    align = best["align"]
    _fill_profit_from_continuation(result, best, dict(page_texts))

    # 2. EBITDA + Net Worth searched doc-wide, aligned to the chosen page's columns.
    previous_lines, previous_index = [], None
    for _i, t in page_texts:
        page_unit = detect_unit_detail(t)[0]
        page_lines = t.split("\n")
        # Only the page physically before this one can run into it.
        carried = previous_lines if previous_index == _i - 1 else []
        previous_lines, previous_index = page_lines, _i
        for n, ln in enumerate(page_lines):
            for rx, key in OTHER_METRICS:
                if (key in result["metrics"] or _in_peer_table(page_lines, n)
                        or (rx.search(ln) and _continues_peer_table(carried, page_lines, n))
                        or _in_other_table(page_lines, n, best["years"])
                        or _in_comparison_table(page_lines, n)):
                    continue
                m = rx.search(ln)
                end = m and (_label_end(ln, m.end()) if key == "netWorth" else m.end())
                if m and _is_clean_data_row(ln, end):
                    mapped = align(ln)
                    if mapped:
                        # An adjusted eligibility page's net worth is taken only when the balance sheet's Total
                        # Equity prints the same figures (Sonaselection), not an adjusted one (Appl).
                        if (key == "netWorth" and _is_eligibility_calculation(t)
                                and not _is_balance_sheet_total_equity(page_texts, mapped)):
                            continue
                        row_unit = _unit_cell(ln, end)[0] or page_unit
                        if _table_disagrees_with_statement(
                                page_lines, n, align, best["metrics"], page_unit,
                                best["unit"] if best["unitStated"] else None):
                            continue
                        if row_unit and best["unitStated"]:
                            mapped = _in_unit(key, mapped, row_unit, best["unit"])
                        if (key == "netWorth"
                                and _too_small_for_profit(mapped, result["metrics"].get("profit"))
                                and not _is_balance_sheet_total_equity(page_texts, mapped)):
                            continue
                        result["metrics"][key] = mapped
                        result["metricPages"][key] = _i
                        result["metricQuotes"][key] = ln.strip()
        if all(k2 in result["metrics"] for _, k2 in OTHER_METRICS):
            break

    if "netWorth" in result["metrics"] and _net_worth_contradicted(page_texts, result["metrics"]["netWorth"]):
        del result["metrics"]["netWorth"], result["metricPages"]["netWorth"], result["metricQuotes"]["netWorth"]

    # 2.4 (item 8b). The balance-sheet lines, read from the LOCATED statement
    # rather than doc-wide. See BALANCE_SHEET_METRICS for why the difference
    # matters: the cash-flow statement carries a row with the same label and
    # the same shape, and whichever came first in the page order would win.
    bs_page = find_balance_sheet_page(page_texts)
    if bs_page is not None:
        bs_text = next((t for i, t in page_texts if i == bs_page), "") or ""
        for ln in bs_text.split("\n"):
            for rx, key in BALANCE_SHEET_METRICS:
                if key in result["metrics"]:
                    continue
                m = rx.search(ln)
                if m and _is_clean_data_row(ln, m.end()):
                    mapped = align(ln)
                    if mapped:
                        result["metrics"][key] = mapped
                        result["metricPages"][key] = bs_page
                        result["metricQuotes"][key] = ln.strip()
        result["balanceSheetPage"] = bs_page

    # 2.5. W-133: the KPI/summary table often has no EPS or Total income row —
    #      fill ONLY those from the richest other candidate page (the restated
    #      P&L), never overwriting a KPI-table value already present.
    result["metrics"], pnl_fill_check = _fill_missing_from_pnl_page(
        result["metrics"], best, candidates)
    for k in result["metrics"]:
        if k not in result["metricPages"]:
            src = max((c for c in candidates if c is not best and k in c["metrics"]),
                      key=lambda c: (c["score"], len(c["years"])))
            result["metricPages"][k] = src["page"]
            result["metricQuotes"][k] = src["quotes"].get(k)
    extra_checks = [pnl_fill_check] if pnl_fill_check else None

    # The database holds million, lakh or crore only: a "Rs in thousands" table is
    # restated in lakhs, never stored under another unit's name (Technocrats).
    if result["unit"] == "thousands":
        result["metrics"] = {k: _in_unit(k, v, "thousands", "lakhs")
                             for k, v in result["metrics"].items()}
        result["unit"] = "lakhs"

    # 3. Plausibility gate (W-33): a metric that fails a named check is DROPPED,
    #    so the consumer sees null-with-a-reason rather than a confident wrong
    #    number. `rejected` carries the failing check and its detail per metric.
    # The share count printed beside the EPS the check is run on.
    eps_page = result["metricPages"].get("eps")
    weighted_shares = next((c["weightedShares"] for c in candidates
                            if c["page"] == eps_page and c["weightedShares"]), None)
    checks, kept, rejected = run_plausibility(
        result["metrics"], result["unitStated"], result["unitPhrase"],
        result["unitPage"], result.get("pnlPage"), weighted_shares=weighted_shares,
        annual_years=result["annualYears"], unit=result["unit"],
        issue_size_rupees=issue_size_rupees, extra_checks=extra_checks,
        segment=segment)
    result["checks"] = checks
    result["metrics"] = kept
    result["rejected"] = rejected

    # 4. Confidence signal — empty, or no revenue/total-income anchor, is low-confidence.
    result["metricsFound"] = len(result["metrics"])
    result["lowConfidence"] = result["metricsFound"] == 0 or not (
        "revenue" in result["metrics"] or "totalIncome" in result["metrics"]
    )

    # 5. W-133: status is OK only when every headline metric (revenue / PAT /
    #    net worth / EPS / total income) is present for at least 2 fiscal
    #    years — anything less (a KPI table missing EPS/total income with no
    #    usable P&L fill, or a genuinely single-year read) stays PARTIAL.
    result["status"] = _compute_status(result["metrics"])
    return result


VALID_SEGMENTS = ("SME", "MAINBOARD")


def parse_segment(argv):
    """`--segment SME` or `--segment=SME`, case-insensitive. Anything else (a
    missing flag, an empty or unrecognised value) is MAINBOARD — the narrower
    plausibility band, so an unknown caller never silently gets the loose one."""
    for i, tok in enumerate(argv):
        value = None
        if tok.startswith("--segment="):
            value = tok.split("=", 1)[1]
        elif tok == "--segment" and i + 1 < len(argv):
            value = argv[i + 1]
        if value is not None:
            value = value.strip().upper()
            return value if value in VALID_SEGMENTS else "MAINBOARD"
    return "MAINBOARD"


def main():
    import memory_guard
    memory_guard.install_memory_ceiling()

    segment = parse_segment(sys.argv[1:])
    # W-148 round 3: `--segment SME` puts its VALUE in the positional list too
    # (it does not start with "--"), which would be read as the input path.
    skip = set()
    for i, tok in enumerate(sys.argv[1:]):
        if tok == "--segment" and i + 1 < len(sys.argv[1:]):
            skip.add(i + 1)
    args = [a for i, a in enumerate(sys.argv[1:])
            if not a.startswith("--") and i not in skip]
    keep = "--keep" in sys.argv

    # Offline test seam: --texts <json> runs the pure core on captured page text
    # ([[pageIndex, "text"], ...]) without a PDF. Used by the unit tests; never on
    # the production path (which always passes a real PDF path/URL).
    if "--texts" in sys.argv:
        try:
            with open(args[0], "r", encoding="utf-8") as fh:
                pages = json.load(fh)
            page_texts = [(int(p[0]), p[1]) for p in pages]
            data = extract_from_texts(page_texts, segment=segment)
            data["pages"] = len(page_texts)
            print(json.dumps(strip_nul_bytes(data)))
            sys.exit(0)
        except MemoryError:
            print(memory_guard.memory_ceiling_error_json(memory_guard.max_rss_mb()))
            sys.exit(memory_guard.EXIT_MEMORY_CEILING)
        except Exception as e:  # noqa: BLE001 — sidecar must always emit JSON
            print(json.dumps({"error": str(e)}))
            sys.exit(2)

    if not args:
        print(json.dumps({"error": "no input path/url"}))
        sys.exit(1)
    src = args[0]
    tmp = None
    try:
        if re.match(r"^https?://", src):
            req = urllib.request.Request(src, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=120) as r:
                content = r.read()
            # NSE/BSE serve RHP/anchor docs as .zip wrappers — unzip to the first PDF
            # member before pdfplumber (built-in zipfile, no new dependency).
            if content[:2] == b"PK":
                import io
                import zipfile
                with zipfile.ZipFile(io.BytesIO(content)) as zf:
                    pdf_name = next((n for n in zf.namelist() if n.lower().endswith(".pdf")), None)
                    if pdf_name is None:
                        print(json.dumps({"error": "zip contains no pdf member"}))
                        sys.exit(0)
                    content = zf.read(pdf_name)
            tmp = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False)
            tmp.write(content)
            tmp.close()
            path = tmp.name
        else:
            path = src
        data = extract(path, segment=segment)
        print(json.dumps(strip_nul_bytes(data)))
    except Exception as e:  # noqa: BLE001 — sidecar must always emit JSON, never crash the caller
        # MAJOR-2 (W-137 round 2): round 1 caught only `MemoryError` here; a
        # C-extension allocation failure under the same RLIMIT_AS ceiling
        # (pdfplumber's deps) instead raises OSError/RuntimeError, which fell
        # through to the generic branch below as an ordinary (soft) failure.
        # `is_memory_exhaustion` recognizes both shapes.
        if memory_guard.is_memory_exhaustion(e):
            print(memory_guard.memory_ceiling_error_json(memory_guard.max_rss_mb()))
            sys.exit(memory_guard.EXIT_MEMORY_CEILING)
        print(json.dumps({"error": str(e)}))
        sys.exit(2)
    finally:
        if tmp and not keep:
            try:
                os.unlink(tmp.name)
            except OSError:
                pass


if __name__ == "__main__":
    main()

"""Positional page-text extraction for exchange anchor-allocation letters (W-39).

WHY THIS EXISTS. An ANCHOR_ALLOCATION_REPORT is a scan of a signed letter. Its
embedded text layer carries the glyphs but no reading order, so `pdf-parse`'s
plain text interleaves the table: one investor's share count lands inside the
next investor's amount, and digits go missing from the row they belong to. Only
per-word coordinates can put the table back together, which is what pdfplumber
gives us and pdf-parse does not.

Three properties of these scans drive the design:

  * The page is skewed, so one y-band does NOT hold a row together across the
    full width - the serial number sits several points above the amount on the
    same line. Rows are rebuilt PER COLUMN, then matched by nearest row centre.
  * Column geometry is a property of the FILING, not of a page. Deriving bands
    per page let a stray numeric in the letterhead shift every column's meaning
    on page 1 while page 2 came out fine (round 1). Bands are therefore computed
    once over every page and then applied to each.
  * Within a cell the x order IS the digit order even when the scan has
    staggered the glyphs onto two baselines, so numeric cells are emitted in
    pure x order.

Output is a single JSON line on stdout (the extract_financials_pdf.py sidecar
convention):

    {"pages": ["# <serial> | <name> | <shares> | <pct> | <price> | <amount>", ...]}

Nothing here interprets the numbers. Character damage ("777.00" for "177.00",
"2 B2 486" for "2,82,486") is the TypeScript parser's problem.
"""

import json
import os
import re
import sys
import threading
import time

# Round 4: import (and thereby pin BLAS/OMP thread env vars) BEFORE pdfplumber
# and, later at runtime, before the OCR route's lazy numpy/cv2 imports inside
# `ocr_pages` — see memory_guard.py's module-level `_pin_blas_thread_env()`.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory_guard  # noqa: E402
import box_lock  # noqa: E402 — light, safe to import first (W-178c round 2)
from json_safe import strip_nul_bytes  # noqa: E402
from pdf_password_errors import is_pdf_password_error  # noqa: E402
from pdf_text import without_padding_spaces  # noqa: E402

import pdfplumber  # noqa: E402

# W-178c round 2: this sidecar's own wait, independent of extract_filing.py's
# EXTRACTOR_LOCK_WAIT_S — the node caller's sidecar timeout is 120s
# (anchor-investors-scraper.ts), so the lock wait must leave enough of that
# budget for the actual page-text extraction that follows.
DEFAULT_ANCHOR_LOCK_WAIT_S = 20
# The node caller stops the sidecar at 120 s. A ruled letter must have read its
# figures by the first limit, leaving the header-anchored route room when they
# do not add up; only a letter that adds up goes on to the names.
GRID_FIGURES_DEADLINE_S = 55
GRID_DEADLINE_S = 105
PROSE_MAX_EDGE_PX = 2400
NAME_MAX_EDGE_PX = 6000


def _anchor_lock_wait_s():
    raw = os.environ.get("ANCHOR_LOCK_WAIT_S")
    if raw is None:
        return DEFAULT_ANCHOR_LOCK_WAIT_S
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_ANCHOR_LOCK_WAIT_S
    return value if value >= 0 else DEFAULT_ANCHOR_LOCK_WAIT_S

COL_GAP_PT = 15.0
# A picture covering more than this share of a page makes it a scan.
SCAN_IMAGE_SHARE = 0.5
# A vertical edge longer than this is a column rule, not the corner of one.
MIN_RULE_PT = 5.0
# Ruled cells that share a border meet within this many points.
SPILL_GAP_PT = 2.0
# Two letters in a row: a word of a name, not a serial number or its punctuation.
WORD_RE = re.compile(r"[A-Za-z]{2}")
ROMAN_SERIAL_RE = re.compile(r"^\W*[ivxIVX]+\W*$")
# Marks a row whose name was read from its own ruled cell, so it is whole.
NAME_FROM_CELL = "="
# Marks a row of a scan's verified ruled grid, where each name was read from its own cell twice.
NAME_FROM_GRID = "+"
ROW_GAP_PT = 7.0
BAND_PAD_PT = 4.0
ROW_ATTACH_PT = 11.0
MIN_NUMERIC_ROWS = 5
MIN_NUMERIC_SHARE = 0.6
SERIAL_RE = re.compile(r"^(\d{1,2})[.,)]?$")
NL = chr(10)


def _has_digit(text):
    return any(c.isdigit() for c in text)


def _clusters(items, key, gap):
    out = []
    for it in sorted(items, key=key):
        if out and key(it) - key(out[-1][-1]) <= gap:
            out[-1].append(it)
        else:
            out.append([it])
    return out


def _centre(group):
    return sum(w["top"] for w in group) / len(group)


def _in_band(words, band):
    lo, hi = band
    return [w for w in words if lo - BAND_PAD_PT <= w["x0"] <= hi + BAND_PAD_PT]


def _plain(words):
    """Free text (the letter body): y-bands, then left to right."""
    rows = _clusters(words, lambda w: w["top"], ROW_GAP_PT)
    return NL.join(
        " ".join(w["text"] for w in sorted(r, key=lambda w: w["x0"])) for r in rows
    )


def column_bands(pages_words):
    """The filing's column x-ranges, learned from every page at once.

    Only numeric cells are used: the name cell is prose whose words sit at every
    x, so clustering over all words smears the columns together. A band survives
    when it is numeric-dominant (that rejects the name column) and runs the
    height of a table on at least one page (that rejects the letterhead, a date,
    a phone number).
    """
    xs = [w["x0"] for words in pages_words for w in words if _has_digit(w["text"])]
    if not xs:
        return []
    bands = [(c[0], c[-1]) for c in _clusters(xs, lambda x: x, COL_GAP_PT)]

    scored = []
    for band in bands:
        numeric_rows = 0
        for words in pages_words:
            for row in _clusters(_in_band(words, band), lambda w: w["top"], ROW_GAP_PT):
                digits = sum(1 for w in row if _has_digit(w["text"]))
                if digits / len(row) >= MIN_NUMERIC_SHARE:
                    numeric_rows += 1
        if numeric_rows >= MIN_NUMERIC_ROWS:
            scored.append((band, numeric_rows))
    if not scored:
        return []
    # A table column carries a cell on nearly every row of the table. Prose that
    # happens to hold a few digits (an address, a date, a phone number) clears
    # the floor above but never comes close to that, so it is dropped here -
    # otherwise it would shift every column one place to the right.
    best = max(n for _, n in scored)
    return [(b, n) for b, n in scored if n >= max(MIN_NUMERIC_ROWS, 0.5 * best)]


SERIAL_BAND_SHARE = 0.5


def has_serial_band(pages_words, bands):
    """Is the leftmost learned band really the serial column (#409)?

    `page_rows` assumes it is. When the serial numbers sit close enough to the
    name column that digits inside names ("EX-TOP 100", "FUND-1") chain onto
    them, the serial cluster turns prose-dominant and `column_bands` drops it;
    the leftmost surviving band is then the SHARE column. Read as a serial,
    it squeezed the name band to nothing between shares and percent, and every
    row came out with no name and no share count ("only 0 investor rows",
    KANOHAR / PRASOLCHEM / RENTOMOJO). A serial cell is a 1-2 digit counter; a
    share cell never is.
    """
    if not bands:
        return False
    cells = [w["text"] for words in pages_words
             for w in _in_band(words, bands[0][0]) if _has_digit(w["text"])]
    if not cells:
        return False
    serial_like = sum(1 for t in cells if SERIAL_RE.match(t))
    return serial_like / len(cells) >= SERIAL_BAND_SHARE


def table_bands(pages_words):
    """`column_bands`, with a `None` serial slot when no serial was learned.

    #409: every learned band is then a value column, and each page finds its
    own serials in `page_rows` (or has none).
    """
    bands = column_bands(pages_words)
    if bands and not has_serial_band(pages_words, bands):
        bands = [(None, 0)] + bands
    return bands


def _page_serial_band(words, centres, first_value_lo):
    """The serial column of one page when no filing-wide band was learned.

    Only 1-2 digit counters left of the first value column and level with a
    table row count; the LEFTMOST tight x-cluster of them is the serial column.
    None when the table prints no serials: the name cell then runs from the
    left margin (name words still attach only to real row centres).
    """
    cands = [
        w for w in words
        if SERIAL_RE.match(w["text"])
        and w["x1"] <= first_value_lo - BAND_PAD_PT
        and any(abs(w["top"] - c) <= ROW_ATTACH_PT for c in centres)
    ]
    if not cands:
        return None
    first = _clusters(cands, lambda w: w["x0"], BAND_PAD_PT * 2)[0]
    return (min(w["x0"] for w in first), max(w["x0"] for w in first))


def _cell_groups(words, centres):
    """Split one column into cells, attaching each to its nearest row centre."""
    cells = [[] for _ in centres]
    for group in _clusters(words, lambda w: w["top"], ROW_GAP_PT):
        c = _centre(group)
        idx = min(range(len(centres)), key=lambda i: abs(centres[i] - c))
        if abs(centres[idx] - c) <= ROW_ATTACH_PT:
            cells[idx].extend(group)
    return cells


def _cells(words, centres, numeric):
    cells = _cell_groups(words, centres)
    if numeric:
        return [" ".join(w["text"] for w in sorted(c, key=lambda w: w["x0"])) for c in cells]
    return [_cell_text(c) for c in cells]


def _cell_text(words):
    """Reading order inside a wrapping NAME cell (W-81).

    A name cell holds one or two printed lines. The scan is skewed, so the words
    of ONE line do not share a `top`: across the ~150pt name column the baseline
    drifts several points. Sorting the cell by `(top, x0)` therefore interleaves
    the lines and scrambles the words - "MOTILAL OSWAL FINVEST / LIMITED" came
    out as "OSWAL OT] LAL FINVEST N4 LI I\4ITE D". Cluster the cell into its own
    sub-lines first (same y-gap rule as everywhere else), then read each
    sub-line left to right, top line first.
    """
    if not words:
        return ""
    lines = _clusters(words, lambda w: w["top"], ROW_GAP_PT)
    return " ".join(
        " ".join(w["text"] for w in sorted(line, key=lambda w: w["x0"]))
        for line in lines
    )


def page_rows(words, bands):
    """Split one page into its table rows. None when the page is not a table.

    Returns
        {"preamble": str,          # everything printed above the table
         "centres": [float],       # the y centre of each row, in points
         "serials": [str],         # serial cell, per row
         "names":   [str],         # name cell from the TEXT LAYER, per row
         "columns": [[str]],       # the numeric columns, each a list per row
         "name_band": (lo, hi)}    # the name column's x range, in points
    """
    if not words:
        return None
    if len(bands) < 3:
        return None

    serial_band, value_bands = bands[0][0], [b for b, _ in bands[1:]]
    if not value_bands:
        return None
    # The row spine is the column with a cell on the most rows - in practice the
    # share count, which is present on every investor row and (unlike the name)
    # never wraps onto a second line. Spining on a wrapping column splits one
    # investor across two output lines, which is how round 1 lost rows.
    spine_band = max(bands[1:], key=lambda item: item[1])[0]
    spine = _clusters(_in_band(words, spine_band), lambda w: w["top"], ROW_GAP_PT)
    if not spine:
        return None
    centres = [_centre(g) for g in spine]

    if serial_band is None:
        serial_band = _page_serial_band(words, centres, value_bands[0][0])
    name_lo = serial_band[1] + BAND_PAD_PT if serial_band else float("-inf")
    name_hi = value_bands[0][0] - BAND_PAD_PT
    name_words = [w for w in words if name_lo <= w["x0"] < name_hi]
    name_groups = _cell_groups(name_words, centres)
    top_of_table = min(w["top"] for g in spine for w in g)
    preamble = [w for w in words if w["top"] < top_of_table - ROW_GAP_PT]
    return {
        "preamble": _plain(preamble) if preamble else "",
        "centres": centres,
        "serials": (_cells(_in_band(words, serial_band), centres, numeric=True)
                    if serial_band else [""] * len(centres)),
        "names": [_cell_text(g) for g in name_groups],
        "name_groups": name_groups,
        "columns": [_cells(_in_band(words, b), centres, numeric=True) for b in value_bands],
        "name_band": (name_lo, name_hi),
    }


NAME_CELL_MAX = 1.5


def ruled_cells(page):
    """Cell boxes of the ruled tables on a born-digital page; none on a scan.

    A scan carries its page as one picture, and whatever text layer sits under it
    is a guess, so its cells prove nothing about a name.
    """
    area = page.width * page.height
    if any(im["width"] * im["height"] > SCAN_IMAGE_SHARE * area for im in page.images):
        return []
    # A row that opens a page often has no line drawn over it, only the column rules:
    # close it where those rules start, or it is no cell at all.
    ends = sorted({e["top"] for e in page.edges if e["orientation"] == "v" and e["height"] > MIN_RULE_PT})
    drawn = [cell for table in page.find_tables() for cell in table.cells]
    # The added lines only supply a cell where none is drawn: run across the whole page they would also cut
    # drawn cells short, or close a page border into one box holding a row and the footer.
    closed = page.find_tables({"explicit_horizontal_lines": ends})
    return drawn + [c for table in closed for c in table.cells if not any(_overlap_box(c, d) for d in drawn)]


def _overlap_box(a, b):
    return min(a[2], b[2]) - max(a[0], b[0]) > 1 and min(a[3], b[3]) - max(a[1], b[1]) > 1


def _inside(word, cell):
    x = (word["x0"] + word["x1"]) / 2.0
    y = (word["top"] + word["bottom"]) / 2.0
    return cell[0] <= x <= cell[2] and cell[1] <= y <= cell[3]


def apply_cell_names(rows, words, cells):
    """Take each investor's name from its own ruled cell, and mark it as whole.

    Grouping words by the nearest row centre loses the outer lines of a name that
    wraps onto three or more lines, or hands them to the row above or below
    ("SERVICES FUND WHITEOAK CAPITAL MID CAP FUND"). The drawn cell says where
    one name ends, so what it holds is the whole name. A cell that spans more
    than one row proves nothing and is left alone. A row is an investor's when it
    carries a serial or a figure: the serial is often printed off the row's
    centre, so it cannot be required.
    """
    lo, hi = rows["name_band"]
    names = list(rows["names"])
    whole = [False] * len(names)
    used = [None] * len(names)
    name_words = [w for w in words if lo <= w["x0"] < hi]
    for i, centre in enumerate(rows["centres"]):
        if not _is_investor_row(rows, i):
            continue
        # A box far wider than the name column is not a name cell (a page border closes one over a row and footer).
        around = [c for c in cells if c[1] < centre < c[3] and c[2] - c[0] <= NAME_CELL_MAX * (hi - lo)]
        held = [(sum(1 for w in name_words if _inside(w, c)), c) for c in around]
        count, cell = max(held, key=lambda item: item[0], default=(0, None))
        shared = [k for k, other in enumerate(rows["centres"]) if cell and cell[1] < other < cell[3]]
        if not count or sum(1 for k in shared if _is_investor_row(rows, k)) != 1:
            continue
        names[i] = _cell_text([w for w in words if _inside(w, cell)])
        whole[i] = True
        used[i] = cell
    return dict(rows, names=names, whole_names=whole, name_cells=used)


def _is_investor_row(rows, i):
    if SERIAL_RE.match((rows["serials"][i] or "").split(" ")[0]):
        return True
    return any(_has_digit(column[i]) for column in rows.get("columns", []))


def _spill(words, cells, edge, below):
    """Text of a name cell left alone on its band just past `edge`, or "".

    A row split by a page break leaves part of its name in a cell of its own,
    with no serial and no figure beside it: under the last investor of one page,
    or above the first investor of the next.
    """
    for cell in cells:
        near = cell[1] if below else cell[3]
        if abs(near - edge[1 if below else 0]) > SPILL_GAP_PT or abs(cell[0] - edge[2]) > SPILL_GAP_PT:
            continue
        inside = [w for w in words if _inside(w, cell)]
        beside = [w for w in words if cell[1] < (w["top"] + w["bottom"]) / 2.0 < cell[3]]
        if inside and len(beside) == len(inside):
            return _cell_text(inside)
    return ""


def unmark_incomplete_names(pages, pages_words, pages_cells):
    """Withdraw "whole" from a cell name whose printed text also lies outside the cell.

    A first line ruled off into a row of its own, or starting in the serial column, leaves the cell holding
    only the rest of the name. A loose line between two investors may belong to either, so both lose it.
    """
    for rows, words, cells in zip(pages, pages_words, pages_cells):
        if not rows:
            continue
        for i, cell in enumerate(rows.get("name_cells", [])):
            if not cell:
                continue
            above = i not in rows.get("joined_above", ()) and _spill(words, cells, (cell[1], None, cell[0]), below=False)
            below = i not in rows.get("joined_below", ()) and _spill(words, cells, (None, cell[3], cell[0]), below=True)
            left = any(
                w["x0"] < cell[0] - SPILL_GAP_PT and cell[1] < (w["top"] + w["bottom"]) / 2.0 < cell[3]
                and WORD_RE.search(w["text"]) and not ROMAN_SERIAL_RE.match(w["text"])
                for w in words
            )
            if above or below or left:
                rows["whole_names"][i] = False
    return pages


def join_split_names(pages, pages_words, pages_cells):
    """Give a name cut in two by a page break back its other part."""
    for i in range(len(pages) - 1):
        here, after = pages[i], pages[i + 1]
        if not here or not after:
            continue
        last = [k for k, cell in enumerate(here.get("name_cells", [])) if cell]
        first = [k for k, cell in enumerate(after.get("name_cells", [])) if cell]
        if not last or not first:
            continue
        end, start = here["name_cells"][last[-1]], after["name_cells"][first[0]]
        tail = _spill(pages_words[i + 1], pages_cells[i + 1], (start[1], None, start[0]), below=False)
        if tail:
            here["names"][last[-1]] += " " + tail
            after["joined_above"] = (first[0],)
        head = _spill(pages_words[i], pages_cells[i], (None, end[3], end[0]), below=True)
        if head:
            after["names"][first[0]] = head + " " + after["names"][first[0]]
            here["joined_below"] = (last[-1],)
    return pages


def render_rows(rows):
    """The `# serial | name | value | ...` page text the TS parser consumes.

    A serial ending in `NAME_FROM_CELL` says the name was read from its own cell.
    """
    lines = []
    if rows["preamble"]:
        lines.append(rows["preamble"])
    for i in range(len(rows["centres"])):
        head = rows["serials"][i].split(" ")[0] if rows["serials"][i] else ""
        m = SERIAL_RE.match(head)
        serial = m.group(1) if m else ""
        if rows.get("whole_names", [])[i:i + 1] == [True]:
            serial += NAME_FROM_CELL
        lines.append("# " + " | ".join(
            [serial, rows["names"][i]] + [c[i] for c in rows["columns"]]))
    return NL.join(lines)


def page_text(words, bands):
    if not words:
        return ""
    rows = page_rows(words, bands)
    return render_rows(rows) if rows else _plain(words)


# --------------------------------------------------------------------------- #
# W-89 — the scanned-report path
#
# Some of these letters carry a DAMAGED machine-OCR text layer rather than a
# clean one: the glyphs themselves are wrong (M -> "N4", I -> "]", W -> "I\4",
# % -> "o/o"), so no amount of positional work recovers the investor NAMES.
# The numeric columns survive that damage well enough to reconcile (the
# published totals check out), and only the name column is unreadable.
#
# So: keep every number from the text layer, and read the names again from the
# pixels — render the page, OCR it with word boxes, and attach each OCR word to
# the text-layer row whose y centre it sits on.
# --------------------------------------------------------------------------- #
NAME_QUALITY_FLOOR = 0.3
OCR_DPI = 300
# #437 slice 4: a page whose rebuilt table has an investor row with NO share
# cell at all (the OCR printed nothing readable there, not a corrupted digit)
# is re-OCR'd once at this higher DPI and rebuilt, on the theory that a
# sharper scan reads the cell the first pass missed entirely. Used only as a
# RETRY - the 300-dpi rebuild is always tried first, and the retry's result
# replaces it only if the retry actually fills every share cell the first
# pass left empty (never partially, never at the cost of a cell that DID
# read at 300 dpi).
RETRY_OCR_DPI = 400

# Words a run of OCR letter-shrapnel is allowed to be re-joined into. Anything
# outside this list is NOT invented: "M OTI LA OS WA" stays as it is and the
# row stays flagged, because "MOTILAL OSWAL" is a guess, not a read.
JOIN_DICTIONARY = (
    "OPPORTUNITIES", "SECURITIES", "MAURITIUS", "MARKETS", "PRIVATE", "CAPITAL",
    "LIMITED", "MUTUAL", "GLOBAL", "SERIES", "EQUITY", "TRUST", "INDIA", "FUND",
    "PVT", "LTD",
)
MAX_JOIN_FRAGMENT = 3

_NAME_ALLOWED_RE = re.compile(r"[^A-Za-z0-9 .,&()'/-]")
_DIGIT_IN_WORD_RE = re.compile(r"[A-Za-z]\d|\d[A-Za-z]")
_SHORT_TOKEN_RE = re.compile(r"^[A-Za-z]{1,2}$")
_REAL_WORD_RE = re.compile(r"^[A-Za-z]{3,}$")
_DANGLING_SERIES_RE = re.compile(r"\b(SERIES|ACCOUNT)\s*$", re.IGNORECASE)

# Short tokens (<=2 letters) legitimately appearing in real entity names --
# country/currency/legal-form abbreviations. A short token in this list does
# not count toward the "run of OCR-shrapnel tokens" signal below.
SHORT_TOKEN_ALLOWLIST = {
    "OF", "&", "AND", "CO", "LTD", "PTE", "PLC", "LP", "LLC", "LLP", "SA", "AG", "NV", "BV", "SE",
    "AB", "AS", "OY", "KK", "DE", "LA", "LE", "DU", "ON", "IN", "TO", "BY", "UK", "US", "UAE", "ODI",
    "FPI", "FII", "MF", "IT", "II", "III", "IV", "VI", "PE", "VC", "HK", "SG", "CH",
}

# The minimum consecutive run of non-allow-listed 1-2 letter tokens that reads
# as OCR shrapnel rather than a real short-form name (W-89b: a run of 4 single
# letters was the old bar; word-fragment shrapnel is often 1-2 letters, not
# always exactly 1, so the run is measured on token length <= 2).
SHRAPNEL_RUN_THRESHOLD = 4


def is_low_confidence_name(name):
    """Python port of `isLowConfidenceName` in src/services/anchor-persister.ts.

    Kept deliberately identical so the extractor's own judgement of "this name
    did not read" is the same judgement the persister's publication gate makes.
    A name is low-confidence when OCR left it with characters no registered
    investor name contains, too short to be a real entity name, or shaped like
    word-fragment shrapnel (W-89b): a run of short OCR-split tokens, a lone
    "0"/"1" standing in for a misread "O"/"I" between two words, too few real
    words to be an entity name, or a dangling "SERIES"/"ACCOUNT" fragment with
    no identifier after it.
    """
    n = (name or "").strip()
    if len(n) < 4:
        return True
    if _NAME_ALLOWED_RE.search(n):
        return True
    if _DIGIT_IN_WORD_RE.search(n):
        return True

    tokens = n.split()

    # A run of short (<=2 letter) tokens is OCR letter/word shrapnel
    # ("M OTI LA FI NV E ST LI M ITE D", "GI RI K M"), not a real name --
    # unless most of the run is legitimate short-form abbreviations.
    short_run = []
    for t in tokens + [""]:
        if _SHORT_TOKEN_RE.match(t):
            short_run.append(t)
        else:
            non_allowed = [s for s in short_run if s.upper() not in SHORT_TOKEN_ALLOWLIST]
            if len(non_allowed) >= SHRAPNEL_RUN_THRESHOLD:
                return True
            short_run = []

    # A lone "0" or "1" standing between two word tokens is a misread "O"/"I"
    # ("CTI 0 N" for "CONVICTION", "AS 0 KA" for "ASOKA") -- real names never
    # isolate a single digit between two letter-only tokens.
    for i in range(1, len(tokens) - 1):
        if (
            tokens[i] in ("0", "1")
            and tokens[i - 1].isalpha()
            and tokens[i - 1].isascii()
            and tokens[i + 1].isalpha()
            and tokens[i + 1].isascii()
        ):
            return True

    # Fewer than 2 real (3+ letter) words means the string is a fragment, not
    # an entity name ("SERIES 1", "ACCOU NT" -- a word split by OCR into two
    # pieces, one too short to count).
    real_words = sum(1 for t in tokens if _REAL_WORD_RE.match(re.sub(r"[^A-Za-z]", "", t)))
    if real_words < 2:
        return True

    # A name that trails off in a bare "SERIES"/"ACCOUNT" with no identifier
    # after it is an incomplete OCR read of a series/account-linked investor.
    if _DANGLING_SERIES_RE.search(n):
        return True

    letters = sum(1 for c in n if c.isalpha())
    return letters / float(len(n)) < 0.6


def low_confidence_share(names):
    """Share of rows whose name is unreadable (blank rows count as unreadable)."""
    if not names:
        return 0.0
    bad = sum(1 for n in names if is_low_confidence_name(n))
    return bad / float(len(names))


def _segment(blob):
    """Split `blob` into dictionary words, or None when it does not split.

    Word-break DP, not greedy: greedy longest-match fails on the overlaps this
    dictionary has ("SECURITIESERIES"-style tails).
    """
    n = len(blob)
    best = [None] * (n + 1)
    best[0] = []
    for i in range(1, n + 1):
        for word in JOIN_DICTIONARY:
            j = i - len(word)
            if j >= 0 and best[j] is not None and blob[j:i] == word:
                best[i] = best[j] + [word]
                break
    return best[n]


def join_letter_runs(text):
    """Re-join OCR letter shrapnel, but only into words we can name.

    "F U N D" -> "FUND" and "L I M I T E D" -> "LIMITED", because those are in
    the dictionary. "M OTI LA OS WA" is left alone: joining it to "MOTILAL
    OSWAL" would be inventing three characters the OCR never read.
    """
    tokens = (text or "").split()
    out, run = [], []

    def flush():
        if not run:
            return
        if len(run) > 1:
            parts = _segment("".join(run))
            if parts:
                out.extend(parts)
                return
        out.extend(run)

    for token in tokens:
        if token.isalpha() and token.isupper() and len(token) <= MAX_JOIN_FRAGMENT:
            run.append(token)
            continue
        flush()
        del run[:]
        out.append(token)
    flush()
    return " ".join(out)


def _overlap(a0, a1, b0, b1):
    return max(0.0, min(a1, b1) - max(a0, b0))


def _row_tolerance(centres):
    gaps = [b - a for a, b in zip(centres[:-1], centres[1:]) if b - a > 0]
    median_gap = sorted(gaps)[len(gaps) // 2] if gaps else 2 * ROW_ATTACH_PT
    return max(ROW_ATTACH_PT, 0.5 * median_gap)


def _nearest_row(top, x0, text, centres, name_band):
    """Row index for an OCR word that overlapped no text-layer name word."""
    lo, hi = name_band
    if not (lo <= x0 < hi):
        return None
    # A serial that the OCR drew slightly wider than the printed column would
    # otherwise be adopted as the first word of the name ("1. NOMURA ...").
    if SERIAL_RE.match(text):
        return None
    idx = min(range(len(centres)), key=lambda i: abs(centres[i] - top))
    return idx if abs(centres[idx] - top) <= _row_tolerance(centres) else None


def ocr_name_cells(ocr_lines, name_groups, centres=None, name_band=None):
    """Attach OCR words to rows by OVERLAP with the text layer's own name words.

    `ocr_lines` is `ocr_pages.ocr_pdf_page_boxes(...)["lines"]` — boxes already
    converted to PDF points, the same frame pdfplumber reports.

    Why overlap and not "nearest row centre": the damage in these text layers is
    in the GLYPHS, never in the geometry, so the text layer already knows where
    every name word sits and which row it belongs to. Matching against those
    boxes is self-correcting — it cannot pull a serial number into a name (a
    serial is not a name word) and it cannot drop a wrapped second line onto the
    row above (the measured failure of centre-matching: row 8 swallowed row 9's
    "MAYBANK SECURITIES PTE LTD"). An OCR word overlapping no name word is
    dropped, UNLESS the fallback below can place it.

    The fallback (`centres` + `name_band` given): a row whose name the text layer
    lost entirely has no boxes to overlap, and without it that row's OCR name
    lands on the row below — DEEPA row 4, "TATA INDIA CONSUMER FUND". Such a word
    is attached to the nearest row centre, guarded by the same `x0` name-column
    test the text layer applies, so it still cannot pull in a serial or a number.
    """
    cells = [[] for _ in name_groups]
    placed = [(i, w) for i, group in enumerate(name_groups) for w in group]
    for line in ocr_lines:
        for word in line.get("words", []):
            x0, top, x1, bottom = word["box"]
            best_idx, best_area = None, 0.0
            for i, w in placed:
                area = (_overlap(x0, x1, w["x0"], w["x1"])
                        * _overlap(top, bottom, w["top"], w["bottom"]))
                if area > best_area:
                    best_idx, best_area = i, area
            if best_idx is None and centres and name_band:
                best_idx = _nearest_row(top, x0, word["text"], centres, name_band)
            if best_idx is not None:
                cells[best_idx].append((top, x0, word["text"]))
    out = []
    for cell in cells:
        # Same rule as the text layer: sub-lines top to bottom, words within a
        # sub-line left to right.
        lines_of_cell, current = [], []
        for top, x0, text in sorted(cell):
            if current and top - current[0][0] > ROW_GAP_PT:
                lines_of_cell.append(current)
                current = []
            current.append((top, x0, text))
        if current:
            lines_of_cell.append(current)
        out.append(" ".join(
            " ".join(t for _top, _x, t in sorted(ln, key=lambda it: it[1]))
            for ln in lines_of_cell))
    return out


def apply_ocr_names(rows, ocr_lines):
    """Replace a page's unreadable name column with the OCR read of it.

    Per row, the text-layer name is kept when the OCR read of that row is itself
    unreadable and the text-layer one is not — the OCR route exists to recover
    names, never to downgrade one that already reads.
    """
    ocr_names = ocr_name_cells(
        ocr_lines, rows["name_groups"], rows["centres"], rows["name_band"])
    names = []
    for i, existing in enumerate(rows["names"]):
        candidate = join_letter_runs(ocr_names[i]) if i < len(ocr_names) else ""
        # Only INVESTOR rows (the ones carrying a serial) are re-read. The
        # table's own "Total" line and its column headings read fine from the
        # text layer, and the OCR degrades them: it read "Total" as "Tota",
        # which the parser then took for a 16th investor and refused the whole
        # letter.
        if not SERIAL_RE.match((rows["serials"][i] or "").split(" ")[0]):
            names.append(existing)
        elif not candidate:
            names.append(existing)
        elif is_low_confidence_name(candidate) and not is_low_confidence_name(existing):
            names.append(existing)
        else:
            names.append(candidate)
    rows = dict(rows)
    rows["names"] = names
    return rows


def has_name_shaped_word(name):
    """True when the cell holds something that could be part of an entity name.

    A run of two or more letters. Deliberately weaker than
    `is_low_confidence_name`: this asks "did the text layer give us ANY name
    material at all?", not "is this name good enough to publish".
    """
    return bool(re.search(r"[A-Za-z]{2,}", name or ""))


def page_needs_ocr(rows, words=None):
    """Should this page be re-read by OCR?

    Three triggers:

      1. Original: more than `NAME_QUALITY_FLOOR` of the rows carry a name the
         publication gate would reject — the historical "the scan's text layer
         is damaged" case.
      2. W-139 (Lumino, MAINBOARD): the page HAS table rows but not one of them
         yields a name-shaped word — every name cell is blank or pure
         punctuation/digits. `low_confidence_share` returns 0.0 for an empty
         name list, so a page like this scored PERFECTLY and never reached OCR;
         the letter then parsed to nothing and the document sat at PENDING
         forever. A page with no name material at all is the strongest possible
         signal that the text layer failed.
      3. W-170 (Qualiance, NSE Emerge): the page has NO text layer at all - not
         damaged glyphs, not blank cells, zero words. `page_rows` returns None
         for it (there is nothing to band into rows), which used to read as "no
         table here" and skip OCR entirely - the letter then parsed to nothing
         and the document sat at PENDING forever, same failure mode as #2 for a
         different reason. `words` (the page's raw `extract_words()` output,
         passed by the caller) distinguishes this from every other `rows is
         None` page: a boilerplate/prose page with no table still has words: a
         page whose PDF content stream is an image and nothing else has none.

    Trigger 3 needs `words` explicitly because `rows is None` alone is
    ambiguous (see the docstring note below); triggers 1-2 are decided from
    `rows` alone and ignore `words` (kept optional for callers that don't have
    it, e.g. the unit tests in test_anchor_report_text_ocr_gate.py).

    A page with no table rows AND some words (prose, a signature block, a page
    whose columns didn't band into a table) is NOT flagged here:
    `apply_ocr_names` needs the text layer's row geometry to place the OCR
    read, so a page with no rows and no words to rebuild from has nothing to
    attach a name-only OCR pass to. `extract()` instead rebuilds trigger-3
    pages' full row geometry from the OCR word boxes themselves (see
    `ocr_full_page_rows`) rather than routing them through `apply_ocr_names`.
    """
    if not rows:
        return words is not None and len(words) == 0
    names = rows["names"]
    if low_confidence_share(names) > NAME_QUALITY_FLOOR:
        return True
    return bool(names) and not any(has_name_shaped_word(n) for n in names)


def ocr_full_page_rows(ocr_lines):
    """Rebuild a page's ENTIRE row geometry from OCR word boxes (W-170, #437).

    `apply_ocr_names` repairs only the name column, because it needs the text
    layer's row centres and name-band geometry to place OCR words. A page with
    a genuinely empty text layer (Qualiance, LCC, JSIPL, LUMINO, HEROMOTORS:
    0 pdfplumber words, one full-page image per page) has no such geometry to
    reuse - there is no "row 4" to attach an OCR name to until the table itself
    is rebuilt.

    W-170 rebuilt it by feeding the OCR boxes back through `column_bands` /
    `page_rows`, the pdfplumber text-layer pipeline. #437 measured that on five
    real NSE letters and found it wrong in both directions - None on the real
    table page, invented rows on the cover page - so the rebuild is now the
    header-anchored `ocr_table_page_rows` below. This name is kept as the
    module's entry point for "rebuild a page with no text layer"; only the
    implementation behind it changed.
    """
    return ocr_table_page_rows(ocr_lines)


# --------------------------------------------------------------------------- #
# #437 - the image-scan table rebuild
#
# `ocr_full_page_rows` above (W-170) reused `column_bands`/`page_rows`, which
# were written for a pdfplumber TEXT layer. On a pure image scan that reuse
# fails in both directions, measured on five real NSE letters:
#
#   * On the real TABLE page it returns None (LCC page 2, HEROMOTORS pages
#     2-4): OCR emits one box per printed CELL, not per word, so a numeric
#     column is a handful of wide boxes whose x0 values never cluster into
#     >=3 bands each carrying >=5 numeric rows.
#   * On the COVER page it hallucinates rows (LCC 20, JSIPL 14, LUMINO 34):
#     the letterhead phone numbers, PIN codes and dates are digits at many x
#     positions, which DO band, so prose fragments came out as investor names
#     and the TS parser then refused the whole letter at zero investor rows.
#
# The rebuild below is geometric and HEADER-ANCHORED instead. A page yields
# rows only when its OCR lines carry the printed table header vocabulary, and
# the columns are the header own cells - never a clustering of whatever digits
# happen to sit on the page. That makes a cover page structurally incapable of
# producing a row, which is the half of the bug that mattered most, and it
# reads the table page the old code could not see at all.
# --------------------------------------------------------------------------- #

# Header cell vocabulary, as (role, patterns). A header block is recognised
# when at least MIN_HEADER_ROLES distinct roles match AND the shares role is
# among them. Patterns match the OCR text with ALL whitespace removed, because
# the OCR splits printed words at random (S ha res / Total anmount / No of Equ
# ity / % ofAnchor) - space-insensitive matching is the only rule that survived
# that damage on all five letters.
HEADER_ROLES = (
    ("serial", (r"^s\.?no\.?$", r"^sr\.?$", r"^sr\.?no\.?$", r"^s\.?$", r"^no\.?$")),
    ("name", (r"nameofthe?anchorinvestors?", r"nameofanchorinvestors?",
              r"nameofthe", r"nameofanchor")),
    ("shares", (r"no\.?ofequityshares?", r"equitysharesallocated",
                r"no\.?ofequity", r"sharesallocated", r"equityshares",
                r"^shares$", r"^sharesallocated$")),
    ("percent", (r"%ofanchor", r"asa%of", r"allocatedasa", r"anchorinvestorportion",
                 r"%oftheanchor", r"^%of$")),
    ("price", (r"bidprice", r"allocationprice", r"anchorinvestorallocation",
               r"perequityshare", r"rs?\.?perequity", r"^bid$")),
    ("amount", (r"totala[nm]{1,2}ount", r"amountallocated", r"^totalamount$",
                r"allocatedin")),
)
MIN_HEADER_ROLES = 3
# How far below the topmost header line the header block can still run. These
# printed headers wrap into 3-6 OCR lines, and the first data row follows
# within a line or two of the last of them.
HEADER_BLOCK_PT = 72.0
# Largest y gap between two consecutive header-label lines that still keeps
# them in one header block. LCC's header prints "Total Amount" 22.8pt above
# "S. No." while its first investor row is 46pt below the last label line, so
# the threshold sits between the two.
HEADER_GAP_PT = 30.0
# A data cell centre must land within this of a column anchor to be assigned
# to it. Deliberately wider than a printed half-column: the OCR box for a
# 12-character amount is drawn wider than the header cell above it.
COLUMN_ATTACH_PT = 46.0
# Lines closer than this in y belong to the same table row band.
OCR_ROW_GAP_PT = 9.0
# Widest an OCR line may be and still be a header CELL. A header block window
# can overlap the preamble sentence above the table ("...have finalized
# allocation of 40,28,400, to Anchor Investors at..."), which is 400+ points
# wide; its centre invented a phantom column that swallowed the name column
# (JSIPL, where every share count and name came out blank).
MAX_HEADER_CELL_PT = 130.0
# Widest a DATA line may be and still be a table cell. Below the table every
# letter prints full-width closing prose, and those lines were voting for the
# name column - which on JSIPL moved `name_idx` onto the share column.
MAX_DATA_CELL_PT = 210.0
# Fewest long-integer cells a column must carry to be taken for the share
# column. Two is the real floor: LCC's Life Insurance sub-table prints ONE
# investor row, and a letter with a single anchor investor is a real case
# (#437's "only 1 investor rows" class), so the spine must form at 1 - but a
# stray pair of digits in a footer must not. The table-header gate above
# already guarantees this is a real table, so 1 is safe here.
MIN_SPINE_CELLS = 1
# A percent cell the scan printed without its "%". The OCR scatters spaces
# THROUGH the digits of these letters ("1 3 .35" for 13.35, "2 6.69" for
# 26.69), so the test is applied to the cell with its spaces removed: at most
# two integer digits, one decimal separator, at most two decimals, and no
# thousands grouping. Kept tight on purpose - a share count or an amount must
# never be re-labelled as a percentage.
_PLAIN_PERCENT_RE = re.compile(r"^[0-9]{1,3}[.,][0-9]{1,2}$|^[0-9]{1,2}$")


def _looks_like_bare_percent(text):
    compact = re.sub(r"\s+", "", text or "")
    if not _PLAIN_PERCENT_RE.match(compact):
        return False
    try:
        value = float(compact.replace(",", "."))
    except ValueError:
        return False
    return 0.0 < value <= 100.0

# --------------------------------------------------------------------------- #
# #437 slice 2 - the OCR-split numeric cell
#
# A 300-dpi scan of an anchor letter does two things to a printed number that
# the parser downstream cannot undo on its own:
#
#  1. It scatters whitespace THROUGH the digit run, because the glyphs of one
#     printed figure are recognised as separate words: "6, 8 5.03 2" is the
#     printed 6,85,032 and "1 1 62,800" is the printed 11,62,800. Every
#     consumer of these cells (parseAmount, parsePercent, splitPriceAndAmount)
#     already drops separators, so the SPACES alone are harmless to the value -
#     but `_looks_like_bare_percent` below is applied to the cell BEFORE the
#     TypeScript side ever sees it, and a spaced-out cell fails it.
#
#  2. Where an investor NAME wraps onto a second printed sub-line, the sidecar
#     merges the two sub-lines of the numeric cell as well, so the one printed
#     figure reads TWICE: "9. 17 9.17" for a single 9.17, "50,650,302
#     50,650,302" for a single amount. That doubled cell is not a percentage by
#     any test, so the row loses its percent cell, `readRow` drops the row from
#     the candidate list, and the shrunken candidate total then makes every
#     OTHER row's printed percentage look inflated - which is the
#     "prints 18.10% but holds 22.16% of the anchor portion" refusal on
#     GLOTTIS, LCCPROJECT and LUMINO, and half of the per-row price
#     disagreements on JSIPL and HEROMOTORS.
#
# Nothing here invents a digit. Whitespace inside a digit run is removed, and a
# cell whose text is EXACTLY one string written twice is collapsed to the one
# string. A cell that is two DIFFERENT figures (two investors merged into one
# band by the geometry) is left exactly as read, and its row stays refused -
# picking one of two real figures would be a guess, not a read.
# --------------------------------------------------------------------------- #
_DIGIT_RUN_SPACE_RE = re.compile(r"(?<=[\d.,])[ 	]+(?=[\d.,])")


def collapse_digit_spaces(text):
    """Remove whitespace that sits INSIDE a run of digits and separators.

    Space between a digit and a LETTER is left alone, so "10,00,14,672.00 HMC"
    keeps its trailing letterhead shrapnel visible rather than being welded on
    to the number.
    """
    previous, out = None, text
    while out != previous:
        previous, out = out, _DIGIT_RUN_SPACE_RE.sub("", out)
    return out


# A COMPLETE printed figure, as the letter prints one: GROUPED (Indian
# 12,34,567 or Western 1,162,800), with an optional two-digit decimal tail, no
# leading zero. Two of THESE separated by a space are two different investors'
# figures the row geometry merged into one cell - never one figure the scanner
# split, because the scanner splits a figure INSIDE a group ("1 00,000,800",
# "3 92,63 8") and each side of such a split fails this test: "1" carries no
# grouping and "00,000,800" leads with a zero.
_WHOLE_FIGURE_RE = re.compile(
    r"^[1-9]\d{0,2}(?:,\d{2})+,\d{3}(?:\.\d{2})?$"
    r"|^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d{2})?$")


def _is_whole_figure(token):
    return bool(_WHOLE_FIGURE_RE.match(token))


def _collapse_exact_repeat(text):
    """"9.179.17" -> "9.17". Only an EXACT doubling, never a near one."""
    n = len(text)
    if n >= 2 and n % 2 == 0 and text[:n // 2] == text[n // 2:]:
        return text[:n // 2]
    return text


def repair_numeric_cell(text):
    """The two OCR separator repairs, in the order they have to run.

    The de-duplication is applied AFTER the space collapse: the two copies of
    the figure are rarely spaced identically ("9. 17" then "9.17"), so they are
    only equal once the spaces are gone.
    """
    if not text or not any(c.isdigit() for c in text):
        return text
    stripped = text.strip()
    # Two COMPLETE printed figures side by side are two investors the row
    # geometry merged, not one figure the scanner split. Welding them would
    # manufacture a number neither investor was allocated, so the cell is
    # returned untouched and the row stays refused downstream.
    tokens = stripped.split()
    if len(tokens) > 1 and all(_is_whole_figure(t) for t in tokens):
        if len(set(tokens)) > 1:
            return stripped
        return tokens[0]
    return _collapse_exact_repeat(collapse_digit_spaces(stripped))


TOTAL_RE = re.compile(r"^(grand\s*)?tota[lI1]?s?\.?$", re.IGNORECASE)
_NUMERIC_CELL_RE = re.compile(r"^[\d\s.,%()/R-]+$", re.IGNORECASE)
_PREAMBLE_TOTAL_RE = re.compile(
    r"allocation\s+of\s+([0-9][0-9,\s.]{4,}?)\s*,?\s*(?:Equity\s+Shares|to\s+Anchor)",
    re.IGNORECASE)


def _squash(text):
    return re.sub(r"\s+", "", (text or "")).lower()


def _line_geometry(line):
    """(x0, top, x1, bottom) of an OCR line box (a 4-point polygon)."""
    xs = [p[0] for p in line["box"]]
    ys = [p[1] for p in line["box"]]
    return min(xs), min(ys), max(xs), max(ys)


def _header_block(lines):
    """The lines forming the printed table header, plus its top y - or None.

    The header is a BLOCK, so roles are collected over a y window rather than
    demanded of a single line: "No. of Equity" and "S ha res" are two OCR
    lines of one printed cell.
    """
    def roles_of(line):
        squashed = _squash(line["text"])
        return set(role for role, patterns in HEADER_ROLES
                   if any(re.search(p, squashed) for p in patterns))

    # Every line that reads as part of a column label, in page order. A printed
    # header cell wraps into several such lines ("No. of Equity" / "S ha res"),
    # and different cells of one header sit at the SAME y, so the header is
    # found as the longest run of these lines with no long unlabelled gap -
    # never as a fixed y window, which on a tight table swallowed the first
    # four investor rows.
    # Only SHORT lines can be column labels. Full-width prose above the table
    # ("Re: Initial public offering of equity shares...", "...at the Anchor
    # Investor Allocation Price of 146/- per Equity Share") matches the same
    # vocabulary and would otherwise join the header run and drag its top
    # 120pt up into the letter body.
    labelled = [(ln, _line_geometry(ln)[1], roles_of(ln)) for ln in lines
                if _line_geometry(ln)[2] - _line_geometry(ln)[0] <= MAX_HEADER_CELL_PT]
    labelled = [item for item in labelled if item[2]]
    if not labelled:
        return None
    labelled.sort(key=lambda item: item[1])

    best = None
    run = []
    for item in labelled + [(None, float("inf"), set())]:
        if run and item[1] - run[-1][1] > HEADER_GAP_PT:
            top = run[0][1]
            roles = set().union(*[r for _ln, _t, r in run])
            # The shares role is the spine of every one of these tables; a run
            # without it is prose that happened to hold "Bid Price".
            if "shares" in roles and len(roles) >= MIN_HEADER_ROLES:
                block = [ln for ln, _t, _r in run]
                # Bring in the unlabelled cells sitting inside the run's own
                # y span - "Portion", "(Rs.)", "Allocated" are header cells
                # whose text carries no role word of its own.
                lo = run[0][1] - 1.0
                hi = run[-1][1] + 1.0
                ids = set(id(ln) for ln in block)
                block += [ln for ln in lines
                          if id(ln) not in ids and lo <= _line_geometry(ln)[1] <= hi]
                score = (len(roles), -top)
                if best is None or score > best[0]:
                    best = (score, block, top)
            run = []
        if item[0] is not None:
            run.append(item)
    return (best[1], best[2]) if best else None


def _column_anchors(header_block):
    """x centre of each header cell, left to right, merged where they overlap.

    The header own cells are the columns. A cover page has no header, so it
    never reaches here - the structural fix for the hallucinated rows.
    """
    # Header cells only: short AND non-numeric. The header window is generous
    # (these printed headers wrap 3-6 OCR lines deep and the first data row can
    # follow immediately), so it can reach over the first investor rows; their
    # numeric cells must not be mistaken for column labels.
    cells = [ln for ln in header_block
             if _line_geometry(ln)[2] - _line_geometry(ln)[0] <= MAX_HEADER_CELL_PT
             and not _is_numeric_cell((ln["text"] or "").strip())]
    centres = sorted(0.5 * (_line_geometry(ln)[0] + _line_geometry(ln)[2])
                     for ln in cells)
    merged = []
    for c in centres:
        if merged and c - merged[-1][-1] <= COLUMN_ATTACH_PT:
            merged[-1].append(c)
        else:
            merged.append([c])
    return [sum(g) / len(g) for g in merged]


def _preamble_total(lines, header_top):
    """The letter own printed total-shares figure, from its preamble.

    The TS parser reconciles the summed investor rows against this, so a page
    printing it must pass it through or the reconciliation has no input.
    """
    for ln in lines:
        if _line_geometry(ln)[1] >= header_top:
            continue
        m = _PREAMBLE_TOTAL_RE.search(ln["text"])
        if m:
            return re.sub(r"\s+", "", m.group(1)).strip(".,")
    return None


def _row_bands(data_lines):
    """Cluster data lines into row bands by y centre."""
    entries = []
    for ln in data_lines:
        x0, top, x1, bottom = _line_geometry(ln)
        entries.append({"text": (ln["text"] or "").strip(), "x0": x0, "x1": x1,
                        "centre": 0.5 * (top + bottom)})
    entries.sort(key=lambda e: e["centre"])
    bands = []
    for e in entries:
        if bands and e["centre"] - bands[-1][-1]["centre"] <= OCR_ROW_GAP_PT:
            bands[-1].append(e)
        else:
            bands.append([e])
    return bands


def _assign_column(entry, anchors):
    centre = 0.5 * (entry["x0"] + entry["x1"])
    idx = min(range(len(anchors)), key=lambda i: abs(anchors[i] - centre))
    return idx if abs(anchors[idx] - centre) <= COLUMN_ATTACH_PT else None


def _is_numeric_cell(text):
    return bool(text) and bool(_NUMERIC_CELL_RE.match(text)) and any(
        c.isdigit() for c in text)


# #437 slice 3 - a grouped number the scan corrupted at the SEPARATOR position.
#
# `_is_numeric_cell` is intentionally strict: it also decides whether a HEADER
# or DATA line is a column label vs. a data cell, and loosening it there would
# let a numeric-looking label (a date, a phone number) leak into the table.
# But `_share_column` and the spine seeding below ask a narrower question -
# "is this a long grouped figure (a share count), even if the scan mangled one
# separator glyph into noise?" - measured on LCC row 3: two investors with
# IDENTICAL share counts print at 10,00,14,672 / 10,00,I4,672 (Citadel) and
# 10,00,14,672 / 10,00,§4,672 (Elite); "§" is not in `_NUMERIC_CELL_RE`'s
# class, so the second cell failed `_is_numeric_cell` outright and never
# became its own spine seed - Elite's whole row merged into Citadel's.
#
# The test below still refuses to invent a digit: it only asks whether the
# text, with any single run of non-digit "noise" characters between two digit
# groups collapsed away, reads as a grouped integer of the right length. A
# name cell (mostly letters) never has enough digits to pass the ratio floor.
_GROUPED_NUMBER_NOISE_RE = re.compile(r"[^0-9.,]")


def _looks_like_grouped_number(text, min_digits=4):
    """A share/serial-shaped cell even where one separator glyph is corrupted.

    Loosely: at least `min_digits` digits, and digits are the large majority
    of the non-space characters (rules out a name cell that merely contains a
    stray digit or two).
    """
    if not text:
        return False
    compact = re.sub(r"\s+", "", text)
    digits = sum(1 for c in compact if c.isdigit())
    if digits < min_digits:
        return False
    non_space = len(compact)
    noise = len(_GROUPED_NUMBER_NOISE_RE.findall(compact))
    # Every non-digit character must be a plausible separator/noise glyph
    # (never a letter), and noise stays a small minority of the cell so a
    # cell like "CRAFT EMERGING MARKET 4" (a name with a stray digit) cannot
    # pass.
    if noise > 0 and noise / float(non_space) > 0.3:
        return False
    return digits / float(non_space) >= 0.6


# A row is anchored on its SHARES cell, never on a y band of everything.
#
# Measured on all five letters: the numeric cells of one investor sit on (or
# within a point or two of) the printed row's first baseline, while the NAME
# wraps two or three lines further down, well past any y-gap threshold. Banding
# by y alone therefore either splits one investor across two rows (JSIPL, where
# two investors' numerics landed in one band) or attaches a wrapped name to the
# row below it (LCC). So: find the share-column cells first - they are the
# spine, one per investor - and assign every other cell, numeric or name, to
# the spine row whose own y span it falls in. That is how the printed table
# reads, and it is stable against both the skew and the OCR line splitting.
#
# A cell belongs to the spine row it is NEAREST to, except that it may never be
# pulled UP past the midpoint between two spine cells - a wrapped name always
# belongs to the row it sits below, never to the one below it.


def _column_cells(bands, anchors, idx):
    out = []
    for band in bands:
        for e in band:
            if _assign_column(e, anchors) == idx:
                out.append(e)
    return sorted(out, key=lambda e: e["centre"])


def _share_column(bands, anchors, name_idx):
    """The column index whose cells are share counts (the row spine).

    In the printed order of every one of these letters the share count is the
    FIRST long-integer column right of the name: name | shares | % | price |
    amount. The amount column also carries long integers - and more of them,
    since a share cell is more often broken by the OCR - so picking "the most
    long-integer cells" chose the AMOUNT column on LCC and merged pairs of
    investors into one row. Leftmost-that-qualifies is the rule the printed
    layout actually guarantees, and it holds on GLOTTIS too, which prints no
    price column at all.
    """
    for idx in range(len(anchors)):
        if idx <= name_idx:
            continue
        score = 0
        for e in _column_cells(bands, anchors, idx):
            if _looks_like_grouped_number(e["text"]) and "%" not in e["text"]:
                score += 1
        if score >= MIN_SPINE_CELLS:
            return idx
    return None


def ocr_table_page_rows(ocr_lines):
    """Rebuild one scanned page table from its OCR line boxes (#437).

    Returns the shape `page_rows` returns, so `render_rows` and the TypeScript
    parser downstream are unchanged - or None when the page carries no printed
    table header (a cover letter, a signature page, an annexure of prose).
    """
    lines = [ln for ln in ocr_lines if (ln.get("text") or "").strip()]
    if not lines:
        return None
    found = _header_block(lines)
    if not found:
        return None
    header, header_top = found
    anchors = _column_anchors(header)
    if len(anchors) < 3:
        return None
    # The header ENDS at its last non-numeric cell line. Anything numeric
    # inside the window is already an investor row (a five-line header and a
    # first row 15pt below it both fit in HEADER_BLOCK_PT), and treating it as
    # header dropped the first four rows of a five-row table.
    header_cells = [ln for ln in header
                    if not _is_numeric_cell((ln["text"] or "").strip())]
    header_bottom = max(_line_geometry(ln)[3] for ln in header_cells)

    header_ids = set(id(ln) for ln in header_cells)
    data = [ln for ln in lines
            if _line_geometry(ln)[1] > header_bottom - OCR_ROW_GAP_PT
            and id(ln) not in header_ids
            and _line_geometry(ln)[2] - _line_geometry(ln)[0] <= MAX_DATA_CELL_PT]
    bands = _row_bands(data)

    # Where the table ENDS: its own Total line. Everything below that is the
    # letter's closing prose; it is excluded from every measurement that
    # follows, because on LCC's Life Insurance sub-table that prose out-voted
    # the real name column and the whole page then rebuilt to nothing.
    table_end = None
    for band in bands:
        if any(TOTAL_RE.match(e["text"]) for e in band):
            table_end = min(e["centre"] for e in band)
            break
    if table_end is not None:
        bands = [b for b in bands if min(e["centre"] for e in b) < table_end + 1.0]

    # Which anchor is the NAME column: the one alphabetic cells actually land
    # on. Found by measurement rather than by position, because SME letters
    # sometimes omit the serial column and shift every index left.
    alpha_hits = {}
    for band in bands:
        for e in band:
            if _is_numeric_cell(e["text"]) or TOTAL_RE.match(e["text"]):
                continue
            idx = _assign_column(e, anchors)
            if idx is not None:
                alpha_hits[idx] = alpha_hits.get(idx, 0) + 1
    if not alpha_hits:
        return None
    name_idx = max(alpha_hits, key=lambda k: alpha_hits[k])

    share_idx = _share_column(bands, anchors, name_idx)
    if share_idx is None:
        return None
    serial_idx = name_idx - 1 if name_idx > 0 else None
    # The PERCENT column: the printed table always places it immediately right
    # of the share count, and the TS parser finds a row by locating its percent
    # cell (`readRow`). On these scans the printed "%" sits in the HEADER only
    # -- the data cells read as bare "18.10" / "2.41" -- so without marking the
    # column here `parsePercent` returns null for every cell and the parser
    # reads zero rows out of a table it was handed correctly. Confirmed on all
    # five letters: LCC, JSIPL, LUMINO, HEROMOTORS and GLOTTIS all print the
    # percent glyph once, in the column label.
    percent_idx = share_idx + 1 if share_idx + 1 < len(anchors) else None

    # The spine: one entry per printed investor row, in page order. The table
    # ends at its own Total line - everything below that is the letter's
    # closing prose and must never become an investor row.
    #
    # Seeded from the share column AND the printed serial column, merged by y.
    # Neither alone is complete on a real scan: the OCR drops or mangles the
    # occasional share cell (LCC, where 3 of 11 share cells came back as one
    # run-together box and three investors merged into one row), and plenty of
    # letters print no serial at all (LUMINO's continuation pages, GLOTTIS's
    # first rows). Taking the union recovers a row whenever EITHER anchor of
    # it survived the scan, which is what "fix the class" means here.
    spine = []
    seeds = list(_column_cells(bands, anchors, share_idx))
    if serial_idx is not None:
        seeds += [e for e in _column_cells(bands, anchors, serial_idx)
                  if SERIAL_RE.match(e["text"].strip())]
    for e in sorted(seeds, key=lambda e: e["centre"]):
        # #437 slice 3: a share cell corrupted at the separator ("§" for ","
        # on LCC row 3's second investor) still counts as a share seed - see
        # `_looks_like_grouped_number`. Using the strict `_is_numeric_cell`
        # here silently dropped that seed and merged two investors into one
        # spine row.
        is_share = _looks_like_grouped_number(e["text"]) and "%" not in e["text"]
        is_serial = bool(SERIAL_RE.match(e["text"].strip()))
        if not (is_share or is_serial):
            continue
        # One printed row yields at most one spine entry: its serial and its
        # share count sit on the same baseline, so the second is a duplicate.
        if spine and e["centre"] - spine[-1]["centre"] <= OCR_ROW_GAP_PT:
            continue
        spine.append(e)
    if table_end is not None:
        spine = [e for e in spine if e["centre"] < table_end - 1.0]
    if not spine:
        return None

    def nearest_row(entry):
        """Index of the spine row this cell belongs to (nearest spine centre).

        Nearest, not last-above: a numeric cell of one investor is printed on
        the same baseline as its share count but the OCR may place it a point
        or two either side (JSIPL lost every share count to the row above when
        this was last-above), while a wrapped name line sits well below its own
        share cell and still nearer to it than to the next row.
        """
        # Never above the first spine cell: everything printed there is the
        # header's own wrapped text ("Price R per Equity Sh a re", "Portion"),
        # which nearest-centre would otherwise hand to investor row 1.
        if entry["centre"] < spine[0]["centre"] - ROW_ATTACH_PT:
            return None
        return min(range(len(spine)),
                   key=lambda i: abs(spine[i]["centre"] - entry["centre"]))

    rows = [{"serial": [], "name_parts": [], "cells": {}, "centre": s["centre"]}
            for s in spine]
    for band in bands:
        if table_end is not None and min(e["centre"] for e in band) >= table_end - 1.0:
            continue
        for e in band:
            idx = _assign_column(e, anchors)
            if idx is None:
                continue
            i = nearest_row(e)
            if i is None:
                continue
            if idx == name_idx:
                if not _is_numeric_cell(e["text"]):
                    rows[i]["name_parts"].append((e["centre"], e["x0"], e["text"]))
                continue
            if serial_idx is not None and idx <= serial_idx:
                rows[i]["serial"].append(e["text"])
                continue
            rows[i]["cells"].setdefault(idx, []).append((e["centre"], e["x0"], e["text"]))

    value_cols = sorted(set(idx for r in rows for idx in r["cells"]))
    total = _preamble_total(lines, header_top)
    preamble = ("Out of the total allocation of %s Equity Shares to the Anchor Investors"
                % total) if total else ""

    def joined(parts):
        return " ".join(t for _c, _x, t in sorted(parts, key=lambda p: (p[0], p[1])))

    def column_text(row, idx):
        # #437 slice 2: repair the OCR's separator damage BEFORE the percent
        # test below, which a spaced-out or doubled cell silently fails.
        text = repair_numeric_cell(joined(row["cells"].get(idx, [])))
        # Restore the percent glyph the scan printed only in the header, so
        # the cell reads as a percentage downstream. Never invented: the
        # column is the one the printed layout puts right of the share count,
        # and a cell that is not a plain number is left exactly as read.
        if idx == percent_idx and _looks_like_bare_percent(text):
            return re.sub(r"\s+", "", text) + "%"
        return text

    return {
        "preamble": preamble,
        "centres": [r["centre"] for r in rows],
        "serials": [re.sub(r"[^0-9]", "", " ".join(r["serial"]))[:2] for r in rows],
        "names": [join_letter_runs(joined(r["name_parts"])) for r in rows],
        "name_groups": [[] for _ in rows],
        "columns": [[column_text(r, idx) for r in rows] for idx in value_cols],
        "name_band": (0.0, 0.0),
    }


def _plain_ocr_lines(ocr_lines):
    """Free text from OCR line boxes (#437 slice 4): y-bands, left to right.

    `_plain` (above) reads pdfplumber WORD dicts (`top`/`x0` fields); OCR
    lines carry a `box` polygon instead (`_line_geometry`) and are already
    line-shaped rather than word-shaped, so they need their own renderer,
    not a call into `_plain`.
    """
    lines = [ln for ln in ocr_lines if (ln.get("text") or "").strip()]
    if not lines:
        return ""
    entries = []
    for ln in lines:
        x0, top, _x1, _bottom = _line_geometry(ln)
        entries.append({"top": top, "x0": x0, "text": ln["text"]})
    rows = _clusters(entries, lambda e: e["top"], ROW_GAP_PT)
    return NL.join(
        " ".join(e["text"] for e in sorted(r, key=lambda e: e["x0"])) for r in rows
    )


def rebuilt_rows_missing_a_share_cell(rows):
    """True when `ocr_table_page_rows`'s rebuild has an investor row with NO
    readable share cell at all (#437 slice 4).

    `share_idx` is always the LOWEST qualifying value column (`_share_column`
    picks the leftmost long-integer column right of the name), so `columns[0]`
    is the shares column whenever the table rebuilt at all. `rows` is the dict
    `ocr_table_page_rows` returns, or None for a page with no printed table -
    the latter is not this function's concern and reads as "nothing missing".
    """
    if not rows or not rows.get("columns"):
        return False
    shares_column = rows["columns"][0]
    return any((cell or "").strip() == "" for cell in shares_column)


class PasswordProtectedError(Exception):
    """Raised by `extract()` when the report's `pdfplumber.open()` fails with a
    password error (OD-36, item 22 slice 22-5, round 2). F-153 — the only REAL
    encrypted filing measured — IS an anchor allocation report, so this
    extractor needs the same one-blank-password-attempt guard
    `extract_filing.py` has, not a re-implementation of it (see
    `pdf_password_errors.py`)."""


def extract(path, ocr=True):
    started = time.monotonic()
    pages_words = []
    pages_cells = []
    try:
        pdf_ctx = pdfplumber.open(path)
    except Exception as exc:  # noqa: BLE001
        # OD-36: one blank-password attempt (pdfplumber.open with no
        # `password=` kwarg tries "" per pdfplumber's own default). On
        # failure this is TERMINAL — raise a named error `main()` catches
        # BEFORE its generic `except Exception`, so the caller gets a
        # distinguishable cause instead of an opaque `{"error": ""}` filed as
        # an ordinary retryable sidecar failure forever.
        if is_pdf_password_error(exc):
            raise PasswordProtectedError(str(exc) or type(exc).__name__) from exc
        raise
    with pdf_ctx as pdf:
        # W-137 sibling: release each page's pdfplumber cache as we go rather
        # than holding the whole document's char/object cache alive at once
        # (same shape as extract_filing.py's prospectus OOM).
        for p in pdf.pages:
            pages_words.append(without_padding_spaces(p).extract_words(y_tolerance=1, x_tolerance=1.5))
            pages_cells.append(ruled_cells(p))
            p.close()
    if ocr and pages_words and not any(pages_words):
        ruled = ruled_table_texts(path, len(pages_words), started)
        if ruled:
            return ruled
    bands = table_bands(pages_words)
    pages = [page_rows(w, bands) for w in pages_words]

    scanned = [
        i for i, rows in enumerate(pages) if page_needs_ocr(rows, pages_words[i])
    ]
    # #437 slice 4: the OCR'd plain text of a scanned page that never rebuilds
    # a table at all (a cover letter, a signature page - `ocr_full_page_rows`
    # returns None for these by design, per the comment below). Before this,
    # such a page fell through to `_plain(pages_words[i])`, which is the
    # PDFPLUMBER text layer - empty for a pure image scan - so a scanned
    # cover page's preamble sentence ("Out of the total allocation of
    # 42,83,755 Equity Shares...") never reached `fullText` at all, even
    # though the OCR read it fine. Tracked per page so the final render can
    # use it as the fallback for exactly those pages.
    ocr_plain_text = {}
    if ocr and scanned:
        import ocr_pages  # local: the OCR stack is only needed on damaged scans

        if ocr_pages.backend_available():
            import anchor_cell_reader

            anchor_cell_reader.set_up_memory()
            anchor_cell_reader.calm_engine(ocr_pages._rapidocr_engine())
            retry_pages = []
            for page in ocr_pages.ocr_pdf_page_boxes(path, scanned, dpi=OCR_DPI):
                idx = page["page"]
                if pages[idx] is not None:
                    pages[idx] = apply_ocr_names(pages[idx], page["lines"])
                else:
                    # W-170 / #437: no text layer at all - rebuild the row
                    # geometry from the OCR boxes themselves rather than
                    # supplementing a name column with no row geometry to
                    # attach to. `ocr_full_page_rows` is header-anchored since
                    # #437, so a cover page returns None here (and falls
                    # through to the OCR's own plain text below) instead of
                    # inventing rows out of the letterhead's phone numbers.
                    pages[idx] = ocr_full_page_rows(page["lines"])
                    if pages[idx] is None:
                        ocr_plain_text[idx] = _plain_ocr_lines(page["lines"])
                    elif rebuilt_rows_missing_a_share_cell(pages[idx]):
                        retry_pages.append(idx)

            # #437 slice 4: one 400-dpi retry, ONLY for pages whose 300-dpi
            # rebuild left an investor row with no readable share cell at
            # all. A sharper scan sometimes reads the cell the first pass
            # missed outright; it never REPLACES a page that already read
            # cleanly, and it is discarded (the 300-dpi rebuild kept) unless
            # it actually clears every gap the first pass left - a retry
            # that fixes one row and breaks another is not an improvement.
            if retry_pages:
                for page in ocr_pages.ocr_pdf_page_boxes(
                    path, retry_pages, dpi=RETRY_OCR_DPI
                ):
                    idx = page["page"]
                    retried = ocr_full_page_rows(page["lines"])
                    if not rebuilt_rows_missing_a_share_cell(retried):
                        pages[idx] = retried

    # Last, so that a page re-read by OCR still takes its names from the cells.
    pages = [
        apply_cell_names(rows, pages_words[i], pages_cells[i]) if rows and pages_cells[i] else rows
        for i, rows in enumerate(pages)
    ]
    pages = join_split_names(pages, pages_words, pages_cells)
    pages = unmark_incomplete_names(pages, pages_words, pages_cells)

    texts = [
        render_rows(rows) if rows else (ocr_plain_text.get(i) or (_plain(w) if w else ""))
        for i, (rows, w) in enumerate(zip(pages, pages_words))
    ]
    return texts


def ruled_table_texts(path, page_count, started):
    """Page texts of a scanned letter rebuilt from its ruled tables, or None.

    None unless every figure reconciles (`anchor_grid.verified`). The text
    outside the tables (date, allocation sentence) is read with them painted out.
    """
    import ocr_pages

    if not ocr_pages.backend_available():
        return None
    import numpy as np
    from PIL import ImageDraw
    import anchor_cell_reader
    import anchor_grid

    anchor_cell_reader.set_up_memory()
    engine = ocr_pages._rapidocr_engine()
    reader = anchor_cell_reader.cell_reader(engine)
    anchor_cell_reader.calm_engine(engine)
    deadline = started + GRID_DEADLINE_S
    # pdfium is not thread-safe: pages are drawn one at a time, straightened
    # side by side, a few at a time so a long letter holds few extra pictures.
    drawing = threading.Lock()

    def upright(index, dpi, **limits):
        with drawing:
            _i, image, scale = next(iter(
                ocr_pages.render_pages_scaled(path, [index], dpi, **limits)))
        return anchor_grid.deskew(image), scale

    pages = [(i, image, scale) for i, (image, scale) in enumerate(
        reader.each(lambda i: upright(i, OCR_DPI), range(page_count)))]

    def name_page(index):
        return upright(index, anchor_grid.NAME_DPI, max_edge=NAME_MAX_EDGE_PX)

    rebuilt = anchor_grid.rebuild(pages, reader, repair_numeric_cell, name_page,
                                  started + GRID_FIGURES_DEADLINE_S, deadline)
    print("ruled tables: %s at %.0fs" % ("read" if rebuilt else "refused",
                                       time.monotonic() - started),
          file=sys.stderr)
    if rebuilt is None:
        return None
    texts = []
    for index, image, scale in pages:
        if time.monotonic() > deadline:
            raise TimeoutError("ruled tables: out of time reading the text outside the tables")
        lines, boxes = rebuilt.get(index, ([], []))
        prose = image.convert("RGB")
        draw = ImageDraw.Draw(prose)
        for box in boxes:
            draw.rectangle([v * scale for v in box], fill=(255, 255, 255))
        prose.thumbnail((PROSE_MAX_EDGE_PX, PROSE_MAX_EDGE_PX))
        found, _elapsed = engine(np.asarray(prose)[:, :, ::-1].copy())
        texts.append(NL.join([f[1] for f in anchor_grid.reading_order(found or [])] + lines))
    every = [line for text in texts for line in text.split(NL) if line.startswith("# ")]
    reason = anchor_grid.mismatch(every, NL.join(texts))
    print("ruled tables: %s" % (reason or "verified"), file=sys.stderr)
    return None if reason else [mark_grid_rows(text) for text in texts]


def mark_grid_rows(text):
    """End each row's serial with `NAME_FROM_GRID`."""
    return NL.join(
        line.replace(" |", NAME_FROM_GRID + " |", 1) if line.startswith("# ") else line
        for line in text.split(NL))


def main():
    # MINOR-3: robust to `python -m` / package-relative invocation, same as
    # ocr_pages.py — see that file's comment for why.
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import memory_guard
    memory_guard.install_memory_ceiling()

    argv = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not argv:
        print(json.dumps({"error": "usage: anchor_report_text.py <pdf-path> [--no-ocr]"}))
        return 1

    # W-178c round 2: acquire the box lock BEFORE any PDF work.
    if not box_lock.acquire(box_lock.resolve_lock_path(), _anchor_lock_wait_s()):
        print("extractor busy: box lock held (W-178c)", file=sys.stderr)
        sys.exit(75)

    try:
        pages = extract(argv[0], ocr="--no-ocr" not in sys.argv[1:])
    except PasswordProtectedError as exc:
        # OD-36 round 2: named and terminal, never the generic `{"error": ...}`
        # shape the TS side would otherwise file as an ordinary retryable
        # sidecar failure. `anchor-investors-scraper.ts`'s `extractPageTexts`
        # checks `parsed.password_protected` before `parsed.error`.
        print(json.dumps({"password_protected": True, "cause": str(exc)}))
        return 1
    except TimeoutError as exc:
        # An unfinished read writes nothing and is retried; falling back to the loose
        # read would blank names that are right.
        print(json.dumps({"timed_out": True, "cause": str(exc)}))
        return 1
    except Exception as exc:  # noqa: BLE001 - the caller only needs the reason
        # MAJOR-4 (W-137 round 2): this sidecar is spawned by
        # anchor-investors-scraper.ts with NO RLIMIT_AS guard at all until
        # now. `anchor_report_text.ts`'s `extractPageTexts` reads
        # `JSON.parse(res.stdout...)` and checks `parsed.error` — it never
        # inspects `res.status` — so the JSON shape is the real contract;
        # exit 3 (matching `memory_guard.EXIT_MEMORY_CEILING`) is set for a
        # memory-ceiling hit so a human/log can tell it apart from an
        # ordinary parse failure, without changing what the TS side reads.
        if memory_guard.is_memory_exhaustion(exc):
            print(memory_guard.memory_ceiling_error_json(memory_guard.max_rss_mb()))
            return memory_guard.EXIT_MEMORY_CEILING
        print(json.dumps({"error": "%s: %s" % (type(exc).__name__, exc)}))
        return 1
    print(json.dumps(strip_nul_bytes({"pages": pages})))
    return 0


if __name__ == "__main__":
    sys.exit(main())

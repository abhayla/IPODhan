"""Rebuild an anchor letter's investor tables from their RULED CELLS.

WHY. The header-anchored OCR rebuild in `anchor_report_text.py` infers columns
from where header words sit. On small SME letters that inference fails: a
narrow table's header cells chain into two columns, two header cells come back
as one OCR box, or a sub-table's header outranks the investor table's. Those
letters then read as ZERO investors. Their tables are ruled, so the printed
lines give the columns exactly and no inference is needed.

Used only when the other routes rebuilt no readable row at all. Nothing here
decides a value is right: the TypeScript parser still checks every row's
percentage against its shares and refuses the letter when they disagree.
"""

import re
import time
from difflib import SequenceMatcher

# Shortest ruling, in PDF points, taken for a table line rather than a glyph
# stroke (horizontal) or a letter stem (vertical).
MIN_H_RULE_PT = 60
MIN_V_RULE_PT = 25
MIN_TABLE_W_PT = 300
MIN_TABLE_H_PT = 60
# A column (row) edge must be inked over this share of the table's height (width).
EDGE_COVER = 0.3
# Wider than the two insets together, so no cell box can turn inside out.
EDGE_MERGE_PX = 10
# Printed lines inside a name cell are read from a sharper render.
NAME_DPI = 400
# A run of ink rows shorter than this many pixels is a speck, not a text line.
MIN_LINE_PX = 8
# Ink over this share of a crop's height (width) is a ruled line, not a letter.
RULE_COVER = 0.9
# How alike the line reads and the whole-cell read of one name must be.
MIN_LIKENESS = 0.85
# Fewer dark pixels than this and a cell holds no character.
MIN_INK_PIXELS = 20

# Header role of one column, tested on its header text with whitespace removed
# (the OCR splits words at random). First match wins: "% of anchor investor
# portion" also says "investor", and "amount of shares" is an amount.
COLUMN_ROLES = (
    ("percent", r"%|percent|asa%|portion\(%|ofanchorinvestorportion"),
    ("price", r"price"),
    ("amount", r"am[o0]u?nt|tota[l1i]a"),
    ("shares", r"sh(a|are|res|ares)|equity"),
    ("name", r"name|investor|scheme"),
)
# The canonical order the parser reads: name, shares, percent, price, amount.
VALUE_ROLES = ("shares", "percent", "price", "amount")
_SHARE_CELL_RE = re.compile(r"^\d{1,3}([,.]\d{2,3})+$|^\d{4,}$")
_TOTAL_WORD_RE = re.compile(r"^(grand)?tota[l1i]?s?$", re.IGNORECASE)


def _clusters(values, gap):
    out = []
    for v in sorted(values):
        if out and v - out[-1][-1] <= gap:
            out[-1].append(v)
        else:
            out.append([v])
    return [sum(g) / len(g) for g in out]


def find_tables(image, scale):
    """[(xs, ys)] cell edges of every ruled table, in PDF points, top first."""
    import cv2
    import numpy as np

    gray = np.asarray(image)
    if gray.ndim == 3:
        gray = cv2.cvtColor(gray, cv2.COLOR_RGB2GRAY)
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C,
                                cv2.THRESH_BINARY_INV, 31, 10)

    def rules(width_pt, height_pt):
        size = (max(1, int(width_pt * scale)), max(1, int(height_pt * scale)))
        return cv2.morphologyEx(ink, cv2.MORPH_OPEN,
                                cv2.getStructuringElement(cv2.MORPH_RECT, size))

    horizontal = rules(MIN_H_RULE_PT, 1 / scale)
    vertical = rules(1 / scale, MIN_V_RULE_PT)
    joined = cv2.dilate(horizontal | vertical, np.ones((3, 3), np.uint8))
    _n, _labels, stats, _c = cv2.connectedComponentsWithStats(joined)
    tables = []
    for x, y, w, h, _area in stats[1:]:
        if w < MIN_TABLE_W_PT * scale or h < MIN_TABLE_H_PT * scale:
            continue
        cols = np.where((vertical[y:y + h, x:x + w] > 0).sum(0) > h * EDGE_COVER)[0]
        rows = np.where((horizontal[y:y + h, x:x + w] > 0).sum(1) > w * EDGE_COVER)[0]
        xs = [e / scale for e in _clusters([int(c) + x for c in cols], EDGE_MERGE_PX)]
        ys = [e / scale for e in _clusters([int(r) + y for r in rows], EDGE_MERGE_PX)]
        if len(xs) >= 4 and len(ys) >= 3:
            tables.append((xs, ys))
    return sorted(tables, key=lambda t: t[1][0])


def cell_boxes(xs, ys, scale, inset=4):
    """Pixel crop box of every cell, rows x columns, inset off the ruling."""
    return [[(int(xs[c] * scale) + inset, int(ys[r] * scale) + inset,
              int(xs[c + 1] * scale) - inset, int(ys[r + 1] * scale) - inset)
             for c in range(len(xs) - 1)] for r in range(len(ys) - 1)]


def read_cell(crop, engine):
    """OCR one cell on its own. A blank cell is not sent to the engine.

    Reading a small crop keeps the digits and decimal points that a full-page
    pass drops or splits ("22 75%", a whole missing percent cell).
    """
    import numpy as np

    pixels = np.asarray(crop.convert("RGB"))
    if not pixels.size or (pixels.mean(axis=2) < 128).sum() < MIN_INK_PIXELS:
        return ""
    big = np.asarray(crop.convert("RGB").resize((crop.width * 2, crop.height * 2)))
    padded = np.pad(big, ((20, 20), (20, 20), (0, 0)), constant_values=255)
    found, _elapsed = engine(padded)
    return " ".join(f[1] for f in reading_order(found or []))


def reading_order(found):
    """OCR boxes top line first, left to right within a line.

    Two boxes are one line when their centres are closer than half a box
    height. A fixed y bucket split one printed line in two ("57, ,420 45,").
    """
    def centre(f):
        return sum(p[1] for p in f[0]) / len(f[0])

    lines = []
    for f in sorted(found, key=centre):
        half = (max(p[1] for p in f[0]) - min(p[1] for p in f[0])) / 2
        if lines and centre(f) - centre(lines[-1][-1]) < half:
            lines[-1].append(f)
        else:
            lines.append([f])
    return [f for line in lines for f in sorted(line, key=lambda f: f[0][0][0])]


def _letters(text):
    return re.sub(r"[^A-Za-z0-9]", "", text or "").upper()


def respace(exact, spaced):
    """`exact` with the word breaks of `spaced`, or None if their letters differ.

    Whole-line recognition gets the letters right but drops most spaces; the
    word-by-word read gets the spaces. Neither is trusted unless the letters
    agree.
    """
    wanted = _letters(exact)
    if not wanted or not spaced:
        return None
    positions = [i for i, c in enumerate(spaced) if c.isalnum()]
    start = "".join(spaced[i] for i in positions).upper().find(wanted)
    if start < 0:
        return None
    breaks, count = set(), 0
    previous = positions[start]
    for count in range(1, len(wanted)):
        current = positions[start + count]
        if " " in spaced[previous:current]:
            breaks.add(count)
        previous = current
    out, seen = [], 0
    for c in exact:
        if c.isalnum():
            if seen in breaks and out and out[-1] != " ":
                out.append(" ")
            seen += 1
        out.append(c)
    return "".join(out).strip()


def text_lines(crop):
    """The crop cut into its printed lines, each trimmed to its ink."""
    import numpy as np
    from PIL import Image

    gray = np.array(crop.convert("L"))
    # A cell border left inside the crop inks every row and would join all the
    # printed lines into one; no letter is this tall or this wide.
    ink = gray < 150
    gray[:, ink.mean(axis=0) > RULE_COVER] = 255
    gray[ink.mean(axis=1) > RULE_COVER, :] = 255
    crop = Image.fromarray(gray)
    ink = gray < 150
    lines, start = [], None
    for y, inked in enumerate(list(ink.any(axis=1)) + [False]):
        if inked and start is None:
            start = y
        elif not inked and start is not None:
            if y - start > MIN_LINE_PX:
                cols = np.where(ink[start:y].any(axis=0))[0]
                lines.append(crop.crop((max(0, int(cols[0]) - 8), max(0, start - 5),
                                        min(crop.width, int(cols[-1]) + 9),
                                        min(crop.height, y + 5))))
            start = None
    return lines


def read_name(crop, engine, cell_text):
    """The printed name, or None when two readings do not agree on its letters.

    Box detection loses a lone letter ("EIF I" read as "EIF"), so each printed
    line is recognised whole, then checked against a second read of it.
    """
    import numpy as np
    import ocr_pages

    def recognise(image):
        found, _elapsed = engine.text_recognizer([image])
        return found[0][0]

    parts = []
    for line in text_lines(crop):
        big = line.resize((line.width * 2, line.height * 2)).convert("RGB")
        pixels = np.asarray(big)[:, :, ::-1].copy()
        exact = recognise(pixels)
        words = " ".join(recognise(w) for w in ocr_pages.split_words(pixels))
        named = respace(exact, words) or respace(exact, cell_text)
        if named is None:
            return None
        parts.append(named)
    name = " ".join(parts)
    # The cell read sees the whole cell at once: if a line was cut wrong, both
    # line reads can agree on nonsense that is nothing like it.
    likeness = SequenceMatcher(None, _letters(name), _letters(cell_text), autojunk=False).ratio()
    return name if name and likeness >= MIN_LIKENESS else None


def page_lines(image, name_image, scale, name_scale, engine, repair, deadline):
    """Investor rows of every ruled table on one page, or None to refuse.

    None means time ran out or a name could not be confirmed. A partly read
    table must never be returned: its missing investors would be
    indistinguishable from a letter that names fewer.
    """
    lines = []
    for xs, ys in find_tables(image, scale):
        cells = []
        for row in cell_boxes(xs, ys, scale):
            if time.monotonic() > deadline:
                return None
            cells.append([read_cell(image.crop(box), engine) for box in row])
        sharp = cell_boxes(xs, ys, name_scale)
        rows = table_rows(cells, repair, lambda r, c, text: read_name(
            name_image.crop(sharp[r][c]), engine, text))
        if rows is None:
            return None
        lines.extend(rows)
    return lines


def _squash(text):
    return re.sub(r"\s+", "", text or "")


def column_roles(header_rows):
    """{role: column index} from each column's header text, or None."""
    roles = {}
    for col in range(len(header_rows[0])):
        text = _squash("".join(row[col] for row in header_rows)).lower()
        role = next((r for r, p in COLUMN_ROLES if re.search(p, text)), None)
        if role and role not in roles:
            roles[role] = col
    return roles if {"name", "shares", "percent"} <= set(roles) else None


def table_rows(cells, repair, name_of=None):
    """`# serial | name | shares | percent | price | amount` lines.

    Empty when the table is not an investor table; None when `name_of` cannot
    confirm an investor's name. `repair` is the OCR separator-damage repair
    applied to numeric cells; `name_of(row, column, text)` rereads a name.
    """
    first = next((i for i, row in enumerate(cells)
                  if any(_SHARE_CELL_RE.match(_squash(c)) for c in row)), None)
    if not first:
        return []
    roles = column_roles(cells[:first])
    if roles is None:
        return []
    lines = []
    for index, row in enumerate(cells[first:], start=first):
        values = {r: repair(row[roles[r]]) if r in roles else "" for r in VALUE_ROLES}
        # A row with any figure is kept, even with its share cell unread: the
        # parser then derives the figure or refuses the letter. Dropping it
        # would silently lose an investor.
        if not any(re.search(r"\d", values[r]) for r in ("shares", "percent", "amount")):
            continue
        percent = _squash(values["percent"])
        if re.match(r"^\d{1,3}(\.\d{1,2})?$", percent):
            percent += "%"
        values["percent"] = percent
        name = row[roles["name"]].strip()
        serial = ""
        if roles["name"] > 0:
            serial = re.sub(r"\D", "", row[roles["name"] - 1])[:2]
        if any(_TOTAL_WORD_RE.match(_squash(c)) for c in row[:roles["shares"]]):
            name, serial = "", ""
        elif name and name_of is not None:
            name = name_of(index, roles["name"], name)
            if name is None:
                return None
        lines.append("# " + " | ".join([serial, name] + [values[r] for r in VALUE_ROLES]))
    return lines

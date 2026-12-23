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

# Shortest ruling, in PDF points, taken for a table line rather than a glyph
# stroke (horizontal) or a letter stem (vertical).
MIN_H_RULE_PT = 60
MIN_V_RULE_PT = 25
MIN_TABLE_W_PT = 300
MIN_TABLE_H_PT = 60
# A column (row) edge must be inked over this share of the table's height (width).
EDGE_COVER = 0.3
EDGE_MERGE_PX = 6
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


def page_lines(image, scale, engine, repair, deadline):
    """Investor rows of every ruled table on one page, or [] if time ran out.

    A partly read table must never be returned: its missing investors would be
    indistinguishable from a letter that names fewer.
    """
    lines = []
    for xs, ys in find_tables(image, scale):
        cells = []
        for row in cell_boxes(xs, ys, scale):
            if time.monotonic() > deadline:
                return []
            cells.append([read_cell(image.crop(box), engine) for box in row])
        lines.extend(table_rows(cells, repair))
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


def table_rows(cells, repair):
    """`# serial | name | shares | percent | price | amount` lines, or [].

    `repair` is the OCR separator-damage repair applied to numeric cells.
    """
    first = next((i for i, row in enumerate(cells)
                  if any(_SHARE_CELL_RE.match(_squash(c)) for c in row)), None)
    if not first:
        return []
    roles = column_roles(cells[:first])
    if roles is None:
        return []
    lines = []
    for row in cells[first:]:
        values = {r: repair(row[roles[r]]) if r in roles else "" for r in VALUE_ROLES}
        if not re.search(r"\d", values["shares"]):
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
        lines.append("# " + " | ".join([serial, name] + [values[r] for r in VALUE_ROLES]))
    return lines

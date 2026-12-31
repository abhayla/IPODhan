"""Rebuild an anchor letter's investor tables from their RULED CELLS.

WHY. The header-anchored OCR rebuild in `anchor_report_text.py` infers columns
from where header words sit. On small SME letters that inference fails: a
narrow table's header cells chain into two columns, two header cells come back
as one OCR box, or a sub-table's header outranks the investor table's. Those
letters then read as ZERO investors. Their tables are ruled, so the printed
lines give the columns exactly and no inference is needed.

Used for a letter with no text layer, and all or nothing: `verified` accepts
the rebuild only when the printed serial numbers, shares, percentages and
amounts all agree with the letter's own total row. Otherwise the letter is
left to the other route.
"""

import re
import sys
import time
from difflib import SequenceMatcher

# Shortest ruling, in PDF points, taken for a table line rather than a glyph
# stroke (horizontal) or a letter stem (vertical).
MIN_H_RULE_PT = 60
MIN_V_RULE_PT = 25
MIN_TABLE_W_PT = 300
MIN_TABLE_H_PT = 60
# Ruling detection, tried in order: (threshold offset, widest break bridged in
# points). The second finds pale dashed row rules; it also picks up more noise,
# so it is only used when the first does not reconcile.
RULE_PASSES = ((10, 2), (3, 3))
# A tilt smaller than this moves a rule by less than its own width.
MIN_SKEW_DEG = 0.05
# A column (row) edge must be inked over this share of the table's height (width).
EDGE_COVER = 0.3
# Wider than the two insets together, so no cell box can turn inside out.
EDGE_MERGE_PX = 10
# Printed lines inside a name cell are read from a sharper render.
NAME_DPI = 400
# A run of ink rows shorter than this many pixels is a speck, not a text line.
MIN_LINE_PX = 8
# A piece of a table continued from another page can be one text row high, and
# its column rules sit within this many points of the table's.
MIN_FRAGMENT_PT = 11
COLUMN_SHIFT_PT = 8
# Share of the table's width a pale ruling must cover.
PALE_RULE_COVER = 0.25
# A dark band across a name cell thicker than this (points) is not a ruling: it covers printed text.
COVER_PT = 4.0
# Ink over this share of a crop's height (width) is a ruled line, not a letter.
RULE_COVER = 0.9
# A leftover of the cell border is at most this many pixels thick, touches a
# side of the crop, and reaches this share of a line's height past that line.
SLIVER_PX = 6
LINE_OVERSHOOT = 0.4
# How alike the line reads and the whole-cell read of one name must be.
MIN_LIKENESS = 0.85
# Fewer dark pixels than this and a cell holds no character.
MIN_INK_PIXELS = 20
# Ink columns closer than this belong to one word; a cell's padding is wider.
CHAR_GAP_PX = 14
# A gap over this share of the letter height is a printed space.
WORD_GAP = 0.33
THIN_WORD_GAP = 0.4
THIN_GLYPH = 0.35
# A printed percentage is rounded to two decimals.
PERCENT_ROUNDING = 0.011
# Rounded percentages of a long list need not add up to exactly 100.
PERCENT_SUM_TOLERANCE = 1.0

# Header role of one column, tested on its header text with whitespace removed
# (the OCR splits words at random). First match wins: "% of anchor investor
# portion" also says "investor", and "amount of shares" is an amount.
COLUMN_ROLES = (
    ("percent", r"%|percent|asa%|portion\(%|ofanchorinvestorportion"),
    # "Total Amount ... at the Anchor Investor Allocation Price" is the amount.
    ("amount", r"tota[l1i]am[o0]u?nt"),
    ("price", r"price"),
    ("amount", r"am[o0]u?nt|tota[l1i]a"),
    ("shares", r"sh(a|are|res|ares)|equity"),
    ("name", r"name|investor|scheme"),
)
# The canonical order the parser reads: name, shares, percent, price, amount.
VALUE_ROLES = ("shares", "percent", "price", "amount")
_SHARE_CELL_RE = re.compile(r"^\d{1,3}([,.]\d{2,3})+$|^\d{4,}$")
# "TOTAL" is often one merged cell over two ruled columns, read "TO7" + "AL".
_TOTAL_WORD_RE = re.compile(r"^(grand)?t[o0][t7][a-z]{0,3}$", re.IGNORECASE)


def _clusters(values, gap):
    out = []
    for v in sorted(values):
        if out and v - out[-1][-1] <= gap:
            out[-1].append(v)
        else:
            out.append([v])
    return [sum(g) / len(g) for g in out]


def skew_angle(image):
    """Degrees to turn the page so its printed lines run level.

    Level lines pile their ink onto few pixel rows, so the right angle is the
    one whose row sums vary most: searched coarsely, then finely.
    """
    import cv2
    import numpy as np

    gray = np.asarray(image.convert("L").reduce(2))
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C,
                                cv2.THRESH_BINARY_INV, 31, 10)
    height, width = ink.shape

    def score(angle):
        turn = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
        rows = cv2.warpAffine(ink, turn, (width, height), flags=cv2.INTER_NEAREST).sum(
            axis=1, dtype=np.float64)
        return float((rows * rows).sum())

    best = max((a / 5 for a in range(-10, 11)), key=score)
    return max((best + a / 50 for a in range(-5, 6)), key=score)


def deskew(image):
    """The page turned upright.

    A third of a degree moves a ruled line by a whole text row across the page,
    which cuts through the letters of closely set rows.
    """
    from PIL import Image

    angle = skew_angle(image)
    if abs(angle) < MIN_SKEW_DEG:
        return image
    return image.convert("RGB").rotate(angle, resample=Image.BICUBIC, fillcolor=(255, 255, 255))


def find_tables(image, scale, rules_pass=RULE_PASSES[0], fragment=False):
    """[(xs, ys)] cell edges of every ruled table, in PDF points, top first.

    With `fragment`, also pieces a single text row high.
    """
    import cv2
    import numpy as np

    gray = np.asarray(image)
    if gray.ndim == 3:
        gray = cv2.cvtColor(gray, cv2.COLOR_RGB2GRAY)
    def rules(width_pt, height_pt, offset, gap_pt):
        ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C,
                                    cv2.THRESH_BINARY_INV, 31, offset)
        size = (max(1, int(width_pt * scale)), max(1, int(height_pt * scale)))
        gap = max(1, int(gap_pt * scale))
        bridged = cv2.morphologyEx(
            ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(
                cv2.MORPH_RECT, (gap, 1) if width_pt > height_pt else (1, gap)))
        return cv2.morphologyEx(bridged, cv2.MORPH_OPEN,
                                cv2.getStructuringElement(cv2.MORPH_RECT, size))

    min_v = MIN_FRAGMENT_PT if fragment else MIN_V_RULE_PT
    min_h = MIN_FRAGMENT_PT if fragment else MIN_TABLE_H_PT
    horizontal = rules(MIN_H_RULE_PT, 1 / scale, *rules_pass)
    # Column rules are unbroken: the faint pass would only add false ones.
    vertical = rules(1 / scale, min_v, *RULE_PASSES[0])
    joined = cv2.dilate(horizontal | vertical, np.ones((3, 3), np.uint8))
    _n, _labels, stats, _c = cv2.connectedComponentsWithStats(joined)
    tables = []
    for x, y, w, h, _area in stats[1:]:
        if w < MIN_TABLE_W_PT * scale or h < min_h * scale:
            continue
        cols = np.where((vertical[y:y + h, x:x + w] > 0).sum(0) > h * EDGE_COVER)[0]
        rows = np.where((horizontal[y:y + h, x:x + w] > 0).sum(1) > w * EDGE_COVER)[0]
        xs = [e / scale for e in _clusters([int(c) + x for c in cols], EDGE_MERGE_PX)]
        ys = [e / scale for e in _clusters([int(r) + y for r in rows], EDGE_MERGE_PX)]
        if len(xs) >= 4 and len(ys) >= (2 if fragment else 3):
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


def _recognise(image, engine):
    """One trimmed piece of a printed line, read by the recogniser alone."""
    import numpy as np

    big = image.resize((image.width * 2, image.height * 2)).convert("RGB")
    found, _elapsed = engine.text_recognizer([np.asarray(big)[:, :, ::-1].copy()])
    return found[0][0]


def _split_reads(line, engine):
    """The line read word by word, cut where the OCR helper finds word gaps."""
    import numpy as np
    import ocr_pages

    big = np.asarray(line.resize((line.width * 2, line.height * 2)).convert("RGB"))[:, :, ::-1]
    return [engine.text_recognizer([w])[0][0][0] for w in ocr_pages.split_words(big.copy())]


def read_value(crop, engine):
    """A header or figure cell, each printed line recognised whole.

    Box detection breaks up a tightly ruled cell ("1,83,168" read as "83 68");
    recognising the trimmed line does not.
    """
    return " ".join(_recognise(line, engine) for line in text_lines(crop))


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


def confirms_part(line, cell_text):
    """Does the whole-cell read hold `line` from a word start to a word end?

    A read that lost a last letter stops inside a word, so confirms nothing.
    """
    wanted = _letters(line)
    if not wanted or not cell_text:
        return False
    positions = [i for i, c in enumerate(cell_text) if c.isalnum()]
    letters = "".join(cell_text[i] for i in positions).upper()

    def whole_words(at):
        first, last = positions[at], positions[at + len(wanted) - 1]
        return ((first == 0 or not cell_text[first - 1].isalnum())
                and (last + 1 == len(cell_text) or not cell_text[last + 1].isalnum()))

    return any(whole_words(m.start()) for m in re.finditer("(?=%s)" % wanted, letters))


def _space_positions(read):
    """How many letters come before each space in `read`."""
    words = read.split()
    return {len(_letters("".join(words[:i]))) for i in range(1, len(words))}


def spaced_as_printed(exact, words):
    """`exact` broken where the page leaves a space, or None.

    `words` are the reads of the line's printed words; their lengths place the
    printed gaps, so a word read "1" for "I" still places one. A gap too narrow
    to cut counts when the line read and the word read both leave a space there.
    """
    lengths = [len(_letters(w)) for w in words]
    letters = _letters(exact)
    short = len(letters) - sum(lengths)
    own = _space_positions(exact)
    if short > 0 and lengths.count(0) == 1:
        # A lone narrow glyph ("I") read as nothing: the rest places it.
        lengths[lengths.index(0)] = short
    elif short:
        # A misread word ("II" read "H") is fine when the line read leaves its
        # own spaces exactly where the printed gaps fall.
        at = {sum(lengths[:i]) for i in range(1, len(lengths))}
        return " ".join(exact.split()) if at == own else None
    breaks, marks, seen = set(), set(), 0
    for word, length in zip(words, lengths):
        if seen:
            breaks.add(seen)
            if not length:
                marks.add(seen)
        breaks |= {seen + at for at in _space_positions(word) if seen + at in own}
        seen += length
    out, seen = [], 0
    for i, c in enumerate(exact):
        if c == " ":
            continue
        if c.isalnum():
            # A "1" leaves wide room beside it: between two digits only the
            # line read's own space counts.
            digits = c.isdigit() and out and out[-1].isdigit()
            if seen in breaks and out and out[-1] != " " and (not digits or seen in own):
                # A gap before "(I)" belongs outside the bracket.
                at = len(out)
                # So does one before a lone series letter, "FUND -I", when the
                # line read spaces it so.
                lone = i + 1 == len(exact) or exact[i + 1] == " "
                if lone and i > 1 and exact[i - 2:i] == " -" and out[-1] == "-":
                    at -= 1
                while at and out[at - 1] in "([":
                    at -= 1
                if not at or out[at - 1] != " ":
                    out.insert(at, " ")
            seen += 1
        elif seen in marks and c not in "()[]" and out and (
                out[-1].isalnum() and (c != "." or i == len(exact) - 1)
                or out[-1] == "." and c == "-"):
            # A dash or ampersand printed on its own keeps its space.
            out.append(" ")
        out.append(c)
    return "".join(out).strip()


def printed_words(line):
    """The line cut at its printed spaces.

    Measured on anchor letters, as a share of the letter height: a gap inside a
    word stays under a quarter, but after a thin glyph it reaches 0.38.
    """
    import numpy as np

    ink = np.asarray(line.convert("L")) < 150
    per_row = ink.sum(axis=1)
    cols = np.where(ink.any(axis=0))[0]
    if not len(cols):
        return []
    band = np.where(per_row > per_row.max() / 4)[0]
    height = band[-1] - band[0] + 1
    starts, ends, glyph = [cols[0]], [], cols[0]
    for left, right in zip(cols, cols[1:]):
        if right - left == 1:
            continue
        # A thin glyph ("I", "l") carries wide margins of its own.
        thin = left - glyph + 1 < height * THIN_GLYPH
        if right - left - 1 > height * (THIN_WORD_GAP if thin else WORD_GAP):
            ends.append(left)
            starts.append(right)
        glyph = right
    ends.append(cols[-1])
    return [line.crop((max(0, int(a) - 4), 0, min(line.width, int(b) + 5), line.height))
            for a, b in zip(starts, ends)]


def _spans(ink):
    """(top, bottom) pixel rows of each run of inked rows taller than a speck."""
    spans, start = [], None
    for y, inked in enumerate(list(ink.any(axis=1)) + [False]):
        if inked and start is None:
            start = y
        elif not inked and start is not None:
            if y - start > MIN_LINE_PX:
                spans.append((start, y))
            start = None
    return spans


def _edge_slivers(ink):
    """Mask of the leftovers of a cell border along the crop's sides.

    A column rule that is not quite upright is left in the crop as a sliver
    slanting across several pixel columns, none of them full enough to count
    as a rule, yet together inking every row. A thin piece at a side that
    stays within one printed line is left alone: it may be a letter ("I").
    """
    import cv2
    import numpy as np

    count, labels, stats, _c = cv2.connectedComponentsWithStats(ink.astype(np.uint8))
    width = ink.shape[1]
    thin = np.zeros(count, dtype=bool)
    for i in range(1, count):
        x, _y, w, _h = stats[i][:4]
        thin[i] = w <= SLIVER_PX and (x == 0 or x + w == width)
    lines = _spans(ink & ~thin[labels])
    sliver = np.zeros(count, dtype=bool)
    for i in np.flatnonzero(thin):
        top, height = stats[i][1], stats[i][3]
        sliver[i] = not any(
            top >= a - LINE_OVERSHOOT * (b - a) and top + height <= b + LINE_OVERSHOOT * (b - a)
            for a, b in lines)
    # Along the top and bottom only a flat piece goes: no letter is this low.
    height = ink.shape[0]
    for i in range(1, count):
        _x, y, _w, h = stats[i][:4]
        if h <= SLIVER_PX and (y == 0 or y + h == height):
            sliver[i] = True
    return sliver[labels]


def _unruled(crop):
    """The crop with any ruled line inside it painted out, and its ink mask."""
    import numpy as np

    gray = np.array(crop.convert("L"))
    # A cell border left inside the crop inks every row and would join all the
    # printed lines into one; no letter is this tall or this wide.
    ink = gray < 150
    gray[:, ink.mean(axis=0) > RULE_COVER] = 255
    gray[ink.mean(axis=1) > RULE_COVER, :] = 255
    if gray.size:
        gray[_edge_slivers(gray < 150)] = 255
    return gray, gray < 150


def covered(crop, scale):
    """Does a solid dark band lie across the cell, hiding part of what is printed there?

    `_unruled` paints such a band out as if it were a ruling, and the lines left over read as a whole name.
    """
    import numpy as np

    solid = (np.asarray(crop.convert("L")) < 150).mean(axis=1) > RULE_COVER
    run = longest = 0
    for row in solid:
        run = run + 1 if row else 0
        longest = max(longest, run)
    return longest > COVER_PT * scale


def under_cover(image, boxes, cells, r, c, scale):
    """Is the name cell closed off from above by a row that is nothing but a dark band?

    A bar over a name's first line has edges long enough to read as rulings, which cuts it into a row of its own.
    """
    top = r
    while top > 0 and not any(cells[top - 1]):
        top -= 1
    if top == r:
        return False
    # One crop down to the name: a thick band is itself taken for a ruling and split between two rows.
    return covered(image.crop((boxes[r][c][0], boxes[top][c][1], boxes[r][c][2], boxes[r][c][3])), scale)


def line_spans(crop):
    """(top, bottom) pixel rows of each printed line of the crop."""
    _gray, ink = _unruled(crop)
    return _spans(ink)


def text_lines(crop):
    """The crop cut into its printed lines, each trimmed to its ink."""
    import numpy as np
    from PIL import Image

    gray, ink = _unruled(crop)
    trimmed = Image.fromarray(gray)
    lines = []
    for top, bottom in line_spans(crop):
        cols = np.where(ink[top:bottom].any(axis=0))[0]
        lines.append(trimmed.crop((max(0, int(cols[0]) - 8), max(0, top - 5),
                                   min(crop.width, int(cols[-1]) + 9),
                                   min(crop.height, bottom + 5))))
    return lines


def read_name(crop, engine, cell_text, deadline=None):
    """The printed name, or None when two readings do not agree on its letters
    or `deadline` passes.

    Box detection loses a lone letter ("EIF I" read as "EIF"), so each printed
    line is recognised whole, then checked against a read of it word by word
    (or against the whole-cell read). Spaces come from the printed gaps.
    """
    parts = []
    for line in text_lines(crop):
        if deadline is not None and time.monotonic() > deadline:
            return None
        exact = _recognise(line, engine)
        words = [_recognise(w, engine) for w in printed_words(line)]
        if not (_letters("".join(words)) == _letters(exact) or confirms_part(exact, cell_text)
                or _letters("".join(_split_reads(line, engine))) == _letters(exact)):
            return None
        named = spaced_as_printed(exact, words)
        if named is None:
            return None
        parts.append(named)
    name = " ".join(" ".join(parts).split())
    # The cell read sees the whole cell at once: if a line was cut wrong, both
    # line reads can agree on nonsense that is nothing like it.
    return name if _like(name, cell_text) else None


def agreed_name(sharp, small, engine, deadline=None):
    """The name two readings confirm, or None.

    First the sharp render against the plain render's line reads, which is
    cheap. Only when they differ is the plain cell read with box detection (slow)
    and each render tried against that; closely set lines that touch at one
    resolution part at the other.
    """
    plain = read_value(small, engine)
    name = read_name(sharp, engine, plain, deadline)
    if name and _letters(name) == _letters(plain):
        return name
    # A word read on its own can fail on narrow glyphs ("IIIB" read "HB")
    # though both renders read the whole line alike: accept that, when the
    # plain render's printed gaps give the very same spaces.
    again = read_name(small, engine, plain, deadline)
    if again and again == read_value(sharp, engine):
        return again
    cell_text = read_cell(small, engine)
    for crop in (sharp, small):
        if deadline is not None and time.monotonic() > deadline:
            return None
        name = read_name(crop, engine, cell_text, deadline)
        if name:
            return name
    return None


def _like(name, cell_text):
    likeness = SequenceMatcher(None, _letters(name), _letters(cell_text), autojunk=False).ratio()
    return bool(name) and likeness >= MIN_LIKENESS


def _squash(text):
    return re.sub(r"\s+", "", text or "")


def column_roles(header_rows):
    """{role: column index} from each column's header text, or None."""
    roles = {}
    for col in range(len(header_rows[0])):
        text = _squash("".join(row[col] for row in header_rows)).lower()
        role = next((r for r, p in COLUMN_ROLES
                     if r not in roles and re.search(p, text)), None)
        if role:
            roles[role] = col
    return roles if {"name", "shares", "percent"} <= set(roles) else None


def header_of(cells, carried=None):
    """(index of the first data row, column roles), or (None, None).

    A table continued on the next page prints no header: it takes the roles of
    the table before it (`carried` = (column count, roles)).
    """
    first = next((i for i, row in enumerate(cells)
                  if any(_SHARE_CELL_RE.match(_squash(c)) for c in row)), None)
    if first is None:
        return None, None
    roles = column_roles(cells[:first]) if first else None
    if roles:
        return first, roles
    if carried and len(cells[0]) == carried[0]:
        return 0, carried[1]
    return None, None


def _named(rows, roles):
    """Does any of `rows` hold words in the name column?"""
    return any(re.search(r"[A-Za-z]{2}", row[roles["name"]]) for row in rows)


def table_rows(cells, repair, name_of=None, carried=None):
    """`# serial | name | shares | percent | price | amount` lines.

    Empty when the table is not an investor table; None when `name_of` cannot
    confirm an investor's name, or a row holds part of a name and no figure. `repair` is the OCR separator-damage repair
    applied to numeric cells; `name_of(row, column, text)` rereads a name.
    """
    first, roles = header_of(cells, carried)
    if roles is None:
        # A continued table with words and no figure at all is the rest of a
        # row broken over the page.
        if carried and cells and len(cells[0]) == carried[0] \
                and column_roles(cells) is None and _named(cells, carried[1]):
            return None
        return []
    if carried and first > 1 and _named(cells[1:first], roles):
        return None
    lines = []
    for index, row in enumerate(cells[first:], start=first):
        values = {r: repair(row[roles[r]]) if r in roles else "" for r in VALUE_ROLES}
        # A row with any figure is kept, even with its share cell unread: the
        # parser then derives the figure or refuses the letter. Dropping it
        # would silently lose an investor.
        if not any(re.search(r"\d", values[r]) for r in ("shares", "percent", "amount")):
            # Words with no figure are part of a neighbouring investor's name
            # (a row broken over a page); dropping them would shorten it.
            if _named([row], roles):
                return None
            continue
        percent = _squash(values["percent"])
        if re.match(r"^\d{1,3}(\.\d{1,2})?$", percent):
            percent += "%"
        values["percent"] = percent
        name = row[roles["name"]].strip()
        found = re.search(r"\d{1,3}", " ".join(row[:roles["name"]]))
        serial = found.group(0) if found else ""
        if _TOTAL_WORD_RE.match(_squash("".join(row[:roles["shares"]]))):
            name, serial = "", ""
        elif name and name_of is not None:
            name = name_of(index, roles["name"], name)
            if name is None:
                return None
        lines.append("# " + " | ".join([serial, name] + [values[r] for r in VALUE_ROLES]))
    return lines


def _number(text):
    """A printed figure as a float, or None. A last group of two digits is paise."""
    cleaned = re.sub(r"[^0-9.,]", "", text or "")
    decimals = re.match(r"^(.*)[.,](\d\d)$", cleaned)
    whole, paise = decimals.groups() if decimals else (cleaned, "0")
    whole = re.sub(r"[.,]", "", whole)
    return float(whole + "." + paise) if whole else None


def _stated_allocation(prose):
    found = re.search(r"allocation\s+of\s+([0-9][0-9,\s]{3,}[0-9])\s*,?\s*"
                      r"(?:equity\s+shares|to\s+anchor)", prose, re.IGNORECASE)
    return float(re.sub(r"\D", "", found.group(1))) if found else None


def mismatch(lines, prose=""):
    """Why the rows before the first total row do not add up, or None if they do.

    Investors are numbered 1..N with none missing, their shares add up to the
    total row (and to the allocation the letter's text states, when it does),
    each percentage is that row's share of the total, and each amount is its
    shares at one price.
    """
    rows = [[f.strip() for f in line[2:].split("|")] for line in lines]
    if any(len(row) != 6 for row in rows):
        return "a row is not an investor row"
    end = next((i for i, r in enumerate(rows) if not r[0] and not r[1]), None)
    if not end:
        return "no total row (%d rows)" % len(rows)
    total = _number(rows[end][2])
    if not total:
        return "total row prints no share count"
    if _stated_allocation(prose) not in (None, total):
        return "total row differs from the stated allocation"
    shares_sum, percent_sum, amount_sum, prices = 0.0, 0.0, 0.0, set()
    for number, row in enumerate(rows[:end], start=1):
        serial, name, shares, percent, price, amount = row
        shares, amount = _number(shares), _number(amount)
        printed = re.match(r"^(\d{1,3}(?:\.\d+)?)%$", percent)
        if serial != str(number) or not name or not shares or not amount or not printed:
            return "investor %d unreadable: %s" % (number, " | ".join(row))
        if abs(float(printed.group(1)) - shares * 100 / total) > PERCENT_ROUNDING:
            return "investor %d percentage is not its share of the total" % number
        each = round(amount / shares, 2)
        if abs(amount - each * shares) > 1 or _number(price) not in (None, each):
            return "investor %d amount is not shares at the price" % number
        prices.add(each)
        shares_sum += shares
        percent_sum += float(printed.group(1))
        amount_sum += amount
    total_amount = _number(rows[end][5])
    if total_amount is not None and abs(total_amount - amount_sum) > 1:
        return "amounts do not add up to the total amount"
    if shares_sum != total:
        return "shares add up to %d of %d" % (shares_sum, total)
    if len(prices) != 1:
        return "rows print different prices"
    if abs(percent_sum - 100) > PERCENT_SUM_TOLERANCE:
        return "percentages add up to %.2f" % percent_sum
    return None


def verified(lines, prose=""):
    return mismatch(lines, prose) is None


def cuts_text(image, xs, above, y, below, scale):
    """Does the boundary at `y` run through printed characters?

    A printed line of some cell then continues well above and well below it; a
    ruling has blank paper on at least one side.
    """
    for box in cell_boxes(xs, [above, below], scale)[0]:
        at = y * scale - box[1]
        if any(top < at - MIN_LINE_PX and bottom > at + MIN_LINE_PX
               for top, bottom in line_spans(image.crop(box))):
            return True
    return False


def straddles(image, box, at):
    """Does a printed word of this crop run through pixel column `at` of it?"""
    crop = image.crop(box)
    _gray, ink = _unruled(crop)
    for top, bottom in line_spans(crop):
        cols = ink[top:bottom].any(axis=0).nonzero()[0]
        start = previous = None
        for x in list(cols) + [None]:
            if start is not None and (x is None or x - previous > CHAR_GAP_PX):
                if start < at - MIN_LINE_PX and previous > at + MIN_LINE_PX:
                    return True
                start = None
            if x is not None and start is None:
                start = x
            previous = x
    return False


def cuts_column(image, ys, left, x, right, scale):
    """Is the boundary at `x` a mark across the text rather than a column rule?

    Words then run through it row after row (a scanner streak down the name
    column). One row alone may be a merged cell such as "TOTAL".
    """
    rows = cell_boxes([left, right], ys, scale)
    crossed = sum(straddles(image, row[0], x * scale - row[0][0]) for row in rows)
    return crossed > max(1, len(rows) // 3)


def holds_two_rows(text):
    """Does a cell read show the figure of a row below a missed ruling?

    A figure cell holds one figure: two of them, or one under words (a header
    that swallowed the first investor), mean two rows.
    """
    tokens = text.split()
    # Grouped figures only: "FUND 2036" is a name, not a second row.
    figures = [t for t in tokens if _SHARE_CELL_RE.match(t) and re.search(r"[,.]", t)]
    return len(figures) > 1 or bool(
        figures and tokens[-1] == figures[-1] and re.search(r"[A-Za-z]{3}", text))


def continued(image, scale, rules_pass, columns):
    """Tables of a page, with any short piece that lines up with `columns`."""
    tables = find_tables(image, scale, rules_pass)
    if columns:
        for xs, ys in find_tables(image, scale, rules_pass, fragment=True):
            inside = any(ys[0] < t[-1] and ys[-1] > t[0] for _x, t in tables)
            if not inside and all(min(abs(x - c) for c in columns) <= COLUMN_SHIFT_PT for x in xs):
                tables.append((xs, ys))
    return sorted(tables, key=lambda t: t[1][0])


def pale_rule(image, xs, top, bottom, scale):
    """The y of a faint ruling between `top` and `bottom` points, or None.

    Looked for across the whole table, so a row is only ever cut where the page
    draws a line between the two rows, never by guessing from the figures.
    """
    import cv2
    import numpy as np

    left, right = xs[0], xs[-1]
    band = [int(left * scale) + 4, int(top * scale), int(right * scale) - 4, int(bottom * scale)]
    if band[3] - band[1] < 3:
        return None
    gray = np.asarray(image.crop((band[0], band[1] - 16, band[2], band[3] + 16)).convert("L"))
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C,
                                cv2.THRESH_BINARY_INV, 31, 3)
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(
        cv2.MORPH_RECT, (max(1, int(3 * scale)), 1)))
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(
        cv2.MORPH_RECT, (max(1, int(20 * scale)), 1)))
    cover = (ink[16:-16] > 0).mean(axis=1)
    if not len(cover) or cover.max() < PALE_RULE_COVER:
        return None
    return (band[1] + int(cover.argmax())) / scale


def total_line_cut(image, box, upper_end, lower_start, engine, left, scale):
    """The y above a row's last line when that line is the printed total.

    A total is often ruled off too faintly to find. Its own label names it, so
    no investor's words can move across this cut.
    """
    label = image.crop((int(left * scale), int(lower_start) - 4, box[0], box[3]))
    if not _TOTAL_WORD_RE.match(_squash(read_value(label, engine))):
        return None
    return (upper_end + lower_start) / 2 / scale


def _each(engine, fn, items):
    """`fn` over `items`, side by side when the engine can (`anchor_cell_reader`)."""
    together = getattr(engine, "each", None)
    return together(fn, items) if together else [fn(item) for item in items]


def read_tables(image, scale, engine, rules_pass, deadline, columns=None):
    """[(xs, ys, cells)] of one upright page, or None when time runs out.

    A row found to hold two printed rows is cut at the pale ruling between
    them, or above its total line, and both halves are read again. With neither
    it stays merged, and the letter will not add up.
    """
    tables = []
    for xs, ys in continued(image, scale, rules_pass, columns):
        kept = [ys[0]]
        for y, below in zip(ys[1:], ys[2:]):
            if not cuts_text(image, xs, kept[-1], y, below, scale):
                kept.append(y)
        ys, cells, r = kept + [ys[-1]], [], 0
        columns = [xs[0]]
        for x, right in zip(xs[1:], xs[2:]):
            if not cuts_column(image, ys, columns[-1], x, right, scale):
                columns.append(x)
        xs = columns + [xs[-1]]
        read = {}

        def value(box):
            return None if time.monotonic() > deadline else read_value(image.crop(box), engine)

        def values(boxes):
            missing = [box for box in boxes if box not in read]
            if missing:
                read.update(zip(missing, _each(engine, value, missing)))
            return [read[box] for box in boxes]

        image.load()
        values([box for row_boxes in cell_boxes(xs, ys, scale) for box in row_boxes])
        while r < len(ys) - 1:
            if time.monotonic() > deadline:
                return None
            boxes = cell_boxes(xs, ys[r:r + 2], scale)[0]
            row = values(boxes)
            if None in row:
                return None
            merged = next((box for box, text in zip(boxes, row) if holds_two_rows(text)), None)
            spans = line_spans(image.crop(merged)) if merged else []
            if len(spans) > 1:
                cut = pale_rule(image, xs, (merged[1] + spans[-2][1]) / scale,
                                (merged[1] + spans[-1][0]) / scale, scale)
                if cut is None:
                    cut = total_line_cut(image, merged, merged[1] + spans[-2][1],
                                         merged[1] + spans[-1][0], engine, xs[0], scale)
                if cut and not cuts_text(image, xs, ys[r], cut, ys[r + 1], scale):
                    ys.insert(r + 1, cut)
                    continue
            cells.append(row)
            r += 1
        tables.append((xs, ys, cells))
    return tables


def rebuild(pages, engine, repair, name_page, figures_deadline, deadline):
    """{page index: (lines, table boxes in points)} for a whole letter, or None.

    Raises TimeoutError when a deadline passes first: an unfinished read proves
    nothing, and must not be taken for a letter that does not add up.

    `pages` is [(index, upright image, scale)]; `name_page(index)` gives the
    sharper (upright image, scale) names are read from. Figures are checked
    first, so a letter that does not add up costs no name reading.
    """
    for rules_pass in RULE_PASSES:
        kept, lines, carried, columns = [], [], None, None
        for index, image, scale in pages:
            tables = read_tables(image, scale, engine, rules_pass, figures_deadline, columns)
            if tables is None:
                raise TimeoutError("ruled tables: out of time reading the figures")
            for xs, ys, cells in tables:
                found = table_rows(cells, repair, carried=carried)
                if found is None:
                    print("ruled tables: a row holds words and no figures", file=sys.stderr)
                    return None
                if not found:
                    continue
                kept.append((index, image, scale, xs, ys, cells, carried))
                carried, columns = (len(cells[0]), header_of(cells, carried)[1]), xs
                lines.extend(found)
            # The first investor table starts at investor 1; if it does not,
            # rows are already lost and later pages cannot bring them back.
            if lines and lines[0].split("|")[0].strip() != "# 1":
                break
        reason = mismatch(lines)
        if reason is None:
            break
        print("ruled tables pass %s: %s" % (rules_pass, reason), file=sys.stderr)
    else:
        return None

    out = {}
    with_tables = sorted({table[0] for table in kept})
    sharp = dict(zip(with_tables, _each(engine, name_page, with_tables)))
    for index, image, scale, xs, ys, cells, before in kept:
        name_image, name_scale = sharp[index]
        boxes = cell_boxes(xs, ys, name_scale)
        small = cell_boxes(xs, ys, scale)

        def name_of(wanted):
            r, c, text = wanted
            if time.monotonic() > deadline:
                return None
            # A word running past the cell's edge means the crop holds only
            # part of the name, and every read of it would agree on that part.
            for edge in (c, c + 1):
                if 0 < edge < len(xs) - 1:
                    around = cell_boxes([xs[edge - 1], xs[edge + 1]], ys[r:r + 2], scale)[0][0]
                    if straddles(image, around, xs[edge] * scale - around[0]):
                        print("ruled tables: name %r runs past its cell" % text, file=sys.stderr)
                        return None
            sharp_cell = name_image.crop(boxes[r][c])
            if covered(sharp_cell, name_scale) or under_cover(name_image, boxes, cells, r, c, name_scale):
                # Blank this one name; the row's figures were checked and stay.
                print("ruled tables: name %r is partly covered" % text, file=sys.stderr)
                return ""
            name = agreed_name(sharp_cell, image.crop(small[r][c]), engine, deadline)
            if name is None:
                print("ruled tables: name %r not confirmed" % text, file=sys.stderr)
            return name

        # Which cells hold names is `table_rows`' decision, so ask it first, then
        # read them together.
        wanted = []
        table_rows(cells, repair, lambda r, c, text: wanted.append((r, c, text)) or text,
                   carried=before)
        name_image.load()
        image.load()
        names = dict(zip([w[:2] for w in wanted], _each(engine, name_of, wanted)))
        named = table_rows(cells, repair, lambda r, c, _text: names[(r, c)], carried=before)
        if named is None:
            if time.monotonic() > deadline:
                raise TimeoutError("ruled tables: out of time reading the names")
            return None
        page_lines, page_boxes = out.setdefault(index, ([], []))
        page_lines.extend(named)
        page_boxes.append((xs[0], ys[0], xs[-1], ys[-1]))
    return out

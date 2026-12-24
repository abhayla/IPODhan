"""The one place a filing page is turned into text, words or tables."""

# Some filings pad a right-aligned figure with space glyphs that lie on top of its digits.
# pdfplumber breaks a word at every space glyph, so "10,259.61" came out as "1 0,259.61"
# and was read as 259.61 (Ujin total assets). A space is padding when the printed glyphs on
# its two sides touch: there is no gap there on the page. Two columns have room between
# them and stay apart (Social Worth prints "64" and "321,914,..." one point apart).
_SAME_LINE = 2.0
_TOUCHING = 0.5


def _padding_spaces(chars):
    lines = {}
    for c in chars:
        if not c["text"].isspace():
            lines.setdefault(int(c["top"] // _SAME_LINE), []).append(c)
    padding = set()
    for c in chars:
        if not c["text"].isspace():
            continue
        row = int(c["top"] // _SAME_LINE)
        line = [g for r in (row - 1, row, row + 1) for g in lines.get(r, ())
                if abs(g["top"] - c["top"]) < _SAME_LINE]
        before = [g["x1"] for g in line if g["x0"] <= c["x0"]]
        after = [g["x0"] for g in line if g["x0"] > c["x0"]]
        if before and after and min(after) - max(before) <= _TOUCHING:
            padding.add((c["x0"], c["top"]))
    return padding


def without_padding_spaces(page):
    """`page` with the space glyphs that overlap printed glyphs removed."""
    padding = _padding_spaces(page.chars)
    if not padding:
        return page
    return page.filter(lambda o: not (o.get("object_type") == "char" and o["text"].isspace()
                                      and (o["x0"], o["top"]) in padding))

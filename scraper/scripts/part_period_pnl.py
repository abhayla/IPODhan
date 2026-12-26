"""Revenue and profit of the part period a filing prints beside its full years (OD-348).

A part-period figure is read only when all of this holds, else it stays blank:
- a statement of profit and loss page heads a part-period column and names its end date;
- the row's full-year figures equal the accepted full-year series, so it is the same basis and unit;
- a second page prints the same figures in the same order;
- no page prints another part-period figure beside those full years.
"""
import itertools
import re

import extract_financials_pdf as P

FIELDS = (("revenue", "revenue"), ("totalIncome", "totalIncome"), ("ebitda", "ebitda"), ("profit", "pat"))
_MONTHS = {"june": 6, "september": 9, "december": 12}
_DAYS = {6: 30, 9: 30, 12: 31}
_NAME = r"(June|September|December)"
_FULL_DATE = re.compile(
    r"\b(?:%s\s+(?:30|31)(?:st|th)?\s*,?\s*|(?:30|31)(?:st|th)?\s+%s\s*,?\s*)(20\d{2})" % (_NAME, _NAME), re.I)
_NUMERIC = re.compile(r"(?<![\d./-])(?:30|31)[./-](0?6|0?9|12)[./-](20\d{2})(?!\d)")
# "30-Jun-25", "30-Sep-2026".
_SHORT_MONTH = re.compile(r"(?<![\d./-])(?:30|31)-(Jun|Sep|Dec)[a-z]*-(\d{2}|20\d{2})(?!\d)", re.I)
# A cell with no figure: the number before it may be the note's, not the part period's.
_EMPTY_CELL = re.compile(r"(?<!\S)(?:-{1,2}|\u2013|\u2014|nil|n\.?a\.?)[*^#]*(?!\S)", re.I)
_BASIS_LABEL = re.compile(r"\b(?:standalone|consolidated)\b", re.I)
_TITLE = re.compile(r"\b(?:statements?|restated|financial)\b", re.I)
_FIGURE = re.compile(r"(?<![\w.])\(?-?\d[\d,]*(?:\.\d+)?\)?(?![\w.])")
_CRORE = {"millions": 0.1, "lakhs": 0.01, "crores": 1.0, "thousands": 0.0001}
_DATA_ROW = re.compile(r"revenue\s+from\s+operations|total\s+income", re.I)
_YEARS_LINE = re.compile(r"^\s*(?:20\d{2}[*^#]*\s*)+$")
_STUB_DAY = re.compile(r"\b%s\s+(?:30|31)\b" % _NAME, re.I)
# Another measure under a similar label: profit for one class of holders is not the profit.
_OTHER_MEASURE = re.compile(r"\bbefore\b|\bmargin\b|\bavailable\s+(?:for|to)\b|\battributable\b|\bcomprehensive\b", re.I)


def _period_end(text):
    """(year, month) of the newest part period the page's column header names, or None."""
    lines = text.split("\n")
    first = next((i for i, ln in enumerate(lines) if _DATA_ROW.search(ln) and len(P.money_values(ln)) >= 2),
                 len(lines))
    header = lines[max(0, first - 12):first]
    joined = " ".join(header)
    found = {(int(m.group(3)), _MONTHS[(m.group(1) or m.group(2)).lower()]) for m in _FULL_DATE.finditer(joined)}
    found |= {(int(y), int(mm)) for mm, y in _NUMERIC.findall(joined)}
    found |= {(int(y) if len(y) == 4 else 2000 + int(y), _MONTHS[{"jun": "june", "sep": "september",
                                                                   "dec": "december"}[m.lower()]])
              for m, y in _SHORT_MONTH.findall(joined)}
    if not found:
        # "September 30, September 30," on one line and "2026 2025" on the next.
        for i, ln in enumerate(header[:-1]):
            stubs = _STUB_DAY.findall(ln)
            below = header[i + 1]
            if stubs and _YEARS_LINE.match(below):
                found.add((int(re.findall(r"20\d{2}", below)[0]), _MONTHS[stubs[0].lower()]))
    if not found or len({month for _, month in found}) != 1:
        return None
    return max(found)


def _spanned_labels(words, columns):
    """The basis of each of `columns` value columns under labels that span several, from the page's
    (x0, x1, top, bottom, text) words; None unless exactly one split puts each label over its middle."""
    rows = []
    for word in sorted(words, key=lambda w: (w[2], w[0])):
        if rows and word[2] - rows[-1][0][2] < 3:
            rows[-1].append(word)
        else:
            rows.append([word])
    labels = []
    for row in rows:
        row = sorted(row)
        figures = [w for w in row if _FIGURE.fullmatch(w[4].strip("()"))]
        if labels and len(figures) >= columns:
            centres = [(w[0] + w[1]) / 2 for w in figures[-columns:]]
            break
        here = [w for w in row if _BASIS_LABEL.fullmatch(w[4].strip("()/"))]
        if here and not _TITLE.search(" ".join(w[4] for w in row)):
            labels = here
    else:
        return None
    fits = []
    for cuts in itertools.combinations(range(1, columns), len(labels) - 1):
        edges = (0,) + cuts + (columns,)
        off = max(abs((w[0] + w[1]) / 2 - sum(centres[a:b]) / (b - a))
                  for w, a, b in zip(labels, edges, edges[1:]))
        fits.append((off, [w[4].strip("()/").lower() for w, a, b in zip(labels, edges, edges[1:]) for _ in range(a, b)]))
    fits.sort(key=lambda f: f[0])
    if not fits or fits[0][0] > 15 or (len(fits) > 1 and fits[1][0] - fits[0][0] < 10):
        return None
    return fits[0][1]


def _other_accounts(text, parts, years, words=None):
    """True when the column labels give the part column another set of accounts than the newest year.

    One "Standalone" or "Consolidated" label per column is read in column order (Sagar Defence: the
    part column consolidated, the three years standalone). Two labels spanning several columns are
    placed by position, and refused when their places are not clear.
    """
    lines = text.split("\n")
    first = next((i for i, ln in enumerate(lines) if _DATA_ROW.search(ln) and len(P.money_values(ln)) >= 2),
                 len(lines))
    labels = [m.group(0).lower() for ln in lines[max(0, first - 6):first] if not _TITLE.search(ln)
              for m in _BASIS_LABEL.finditer(ln)]
    if len(set(labels)) < 2:
        return False
    if len(labels) != parts + years:
        labels = _spanned_labels(words or [], parts + years)
        if labels is None:
            return True
    return any(label != labels[parts] for label in labels[:parts])


def _rows(text, label, count):
    """Every row of `label` on the page holding exactly `count` figures (two note numbers allowed)."""
    for raw in text.split("\n"):
        ln = P._rejoin_split_initial(raw)
        m = label.search(ln)
        if not m or P._NOT_THE_METRIC_ROW.search(ln) or P._DAY_COUNT.search(ln):
            continue
        if _OTHER_MEASURE.search(ln) or P._SEGMENT_PROFIT.search(ln):
            continue
        cells = ln[m.end():]
        figures = _FIGURE.search(cells)
        # From the first figure on: a dash inside a row formula ("(v - vi)") is no cell.
        if figures and _EMPTY_CELL.search(cells[figures.start():]):
            continue
        values = P.money_values(cells)
        extra = len(values) - count
        if 0 <= extra <= 2 and all(v == int(v) and 0 < abs(v) < 100 for v in values[:extra]):
            yield values[extra:], raw.strip()


def read(page_texts, pnl, words_by_page=None):
    """[{fiscalYear, periodEnd, partYear, revenue?, totalIncome?, ebitda?, pat?, cells}], amounts in crore."""
    unit = _CRORE.get(pnl.get("unit")) if pnl.get("unitStated") else None
    if unit is None:
        return []
    pages = P._without_standalone_statements(page_texts)
    anchors = {}
    for index, text in pages:
        parsed = P._parse_pnl_page(text)
        if not parsed or not parsed.get("partColumns"):
            continue
        end = _period_end(text)
        if end and not _other_accounts(text, parsed["partColumns"], len(parsed["years"]),
                                       (words_by_page or {}).get(index)):
            anchors[index] = (end, parsed["partColumns"])
    if not anchors or len(set(anchors.values())) != 1:
        return []
    (year, month), parts = next(iter(anchors.values()))
    # The part period follows the newest full year and ends within twelve months of it; a date from a
    # sentence about an earlier year would file these figures under a year already finished.
    newest = max((int(y) for s in (pnl.get("metrics") or {}).values() for y in s), default=None)
    if year != newest:
        return []
    row = {"fiscalYear": year + 1, "periodEnd": "%04d-%02d-%02d" % (year, month, _DAYS[month]), "partYear": True}
    cells = {}
    for metric, column in FIELDS:
        series = (pnl.get("metrics") or {}).get(metric) or {}
        if len(series) < 2:
            continue
        full = [series[y] for y in sorted(series, key=int, reverse=True)]
        labels = [rx for rx, key in P.PNL_METRICS + P.OTHER_METRICS if key == metric]
        seen = {}
        for index, text in pages:
            for label in labels:
                for values, quote in _rows(text, label, parts + len(full)):
                    if values[parts:] == full:
                        seen.setdefault(values[0], []).append((index, quote))
        if len(seen) != 1:
            continue
        value, where = next(iter(seen.items()))
        on_header = [(i, q) for i, q in where if i in anchors]
        others = [i for i, _ in where if on_header and i != on_header[0][0]]
        if not on_header or not others:
            continue
        row[column] = round(value * unit, 4)
        cells[column] = {"page": on_header[0][0], "quote": on_header[0][1], "secondPage": others[0]}
    top = row.get("totalIncome", row.get("revenue"))
    if top is None:
        return []
    # A profit or EBITDA above the period's income is a misread column.
    for column in ("revenue", "pat", "ebitda"):
        if column in row and row[column] > top * 1.001:
            return []
    row["cells"] = cells
    return [row]


def merge(figures, part):
    """Join the part period's profit and loss onto the balance sheet row of the same end date."""
    out = [dict(f) for f in figures]
    for row in part:
        held = next((f for f in out if f["periodEnd"] == row["periodEnd"]), None)
        if held is None:
            if any(f["fiscalYear"] == row["fiscalYear"] for f in out):
                continue
            out.insert(0, {**row, "isConsolidated": None})
        else:
            held.update({k: v for k, v in row.items() if k not in ("cells", "fiscalYear", "periodEnd", "partYear")})
            held["cells"] = {**held["cells"], **row["cells"]}
    return out

"""Per-period KPIs and balance-sheet lines, read from the document's own tables (document reading 4a).

A value is kept only when a SECOND row of the same document prints the same number for the same
period (decision_eps, row E-DOC-pr1), and no row prints a different one. Anything else stays blank:
a wrong figure on the page is worse than a missing one. EBITDA, ratios and totals are never computed.
"""
import re

import financial_ratios
from extract_financials_pdf import _normalize_numbers, detect_unit_detail

# Label at the start of the line (after a list marker). "ROE/RoNW" names two measures and matches none.
_MARKER = r"^\s*(?:\(?\s*[a-z0-9]{1,3}\s*[).]\s+|[-•]\s*)?"
_Q = "[\"'“”’‘]*"
RATIO_LABELS = {
    "roe": r"(?:return\s+on\s+(?:average\s+)?equity(?!\s*share)|roe\b(?!\s*/))",
    "ronw": r"(?:return\s+on\s+(?:average\s+)?net\s*worth|ronw\b(?!\s*/))",
    "roce": r"(?:return\s+on\s+(?:average\s+)?capital\s+employed|roce\b)",
    "debtToEquity": r"(?:(?:total\s+|gross\s+)?debt\s*(?:[-/]|to)\s*(?:total\s+)?equity)",
    "nav": r"(?:net\s+asset\s+value(?:\s*\(\s*nav\s*\))?\s*(?:\(nav\)\s*)?per\s+(?:equity\s+)?share|nav\s+per\s+(?:equity\s+)?share)",
}
MONEY_LABELS = {
    "totalAssets": r"total\s+assets\b(?!\s*(?:and|&|\())",
    "totalLiabilities": r"total\s+liabilities\b(?!\s*(?:and|&))",
    "totalBorrowing": r"total\s+borrowings?\b",
    "reserves": r"(?:other\s+equity|reserves?\s+(?:and|&)\s+surplus)\b(?!\s*as\s+per)",
}
_LABELS = [(k, re.compile(_MARKER + v, re.I), False) for k, v in RATIO_LABELS.items()]
_LABELS += [(k, re.compile(_MARKER + v, re.I), True) for k, v in MONEY_LABELS.items()]

# Parenthesised words after the label: "(RoE)", "(in %)", "(times)", "(D)".
_WORDY_GROUP = re.compile(r"\([^()\d]*(?:\d[^()\d]*)?[A-Za-z%₹][^()]*\)")
_RATIO_VALUE = re.compile(r"^(\()?(-?\d[\d,]*\.\d+)\s*%?(\))?%?[*^#]*$")
_MONEY_VALUE = re.compile(r"^(\()?(-?(?:\d{1,3}(?:,\d{2,3})+|\d{3,})(?:\.\d+)?|-?\d+\.\d+)(\))?[*^#]*$")
_BLANK = re.compile(r"^(?:NA|N\.A\.?|Nil|-|–|—)[*^#]*$", re.I)
# What may stand between a label and its first figure: footnote marks and unit words, not prose.
_FOOTNOTE = re.compile(
    r"^(?:\(\d{1,2}\)[*^#$]*|\d{1,2}|[*^#$:%]+|ratio|times|as|restated|per|in|rs\.?|inr|₹|million|lakhs?|crores?|x)$", re.I)
_BRACKETED = re.compile(r"\[[^\]]*[A-Za-z][^\]]*\]")

_STATUTORY_ROW = re.compile(r"trade\s+payables?\s+turnover|debt\s+service\s+coverage", re.I)
# A return is kept only when it is printed as a percentage; a debt to equity printed as one is not.
_RETURNS = ("roe", "ronw", "roce")
_AS_MULTIPLE = re.compile(r"\btimes\b|\(x\)", re.I)
# Money is read only from the issuer's own statement or summary pages: a subsidiary's, associate's or
# joint venture's highlights, a component audit note or an insurance table print the same labels.
_OWN_STATEMENT = re.compile(
    r"statements?\s+of\s+(?:restated\s+)?(?:consolidated\s+|standalone\s+)?assets\s+and\s+liabilities|balance\s+sheet|"
    r"(?:summary|restated)[^\n]{0,60}(?:financial\s+(?:information|statements?|data)|assets\s+and\s+liabilities)", re.I)
_NOT_OWN_STATEMENT = re.compile(r"did\s+not\s+audit|Ind\s*AS\s*105|insured\s+assets", re.I)


# A pro forma table restates the year as if an acquisition had already happened: not the year's figure.
_PRO_FORMA = re.compile(r"pro[\s-]*forma", re.I)
_PRO_FORMA_REACH = 45


def _wrong_unit(key, line):
    if key in _RETURNS:
        return "%" not in line or bool(_AS_MULTIPLE.search(line))
    return key == "debtToEquity" and "%" in line


_STUB = re.compile(r"\b(June|September|December)\s*(30|31),?\s*(20\d{2})", re.I)
_DAY_MONTH = re.compile(
    r"\b(?:(June|September|December|March)\s*(30|31)|(30|31)(?:st|th)?\s+(June|September|December|March))"
    r"(?:\s*,?\s*(20\d{2}))?", re.I)
_MONTHS = {"march": 3, "june": 6, "september": 9, "december": 12}
# Years alone, allowing one or two row-label words ("Particulars 2026 2025").
_YEARS_LINE = re.compile(r"^\s*(?:[A-Za-z]+\s+){0,2}(?:20\d{2}[*^]?\s*)+$")

UNIT_CRORE = {"millions": 0.1, "lakhs": 0.01, "crores": 1.0, "thousands": 0.0001}
# Printed precision differs between the two places (0.39 and 0.39x; 4,762.59 and 4,762.6).
RATIO_TOLERANCE = 0.011
MONEY_TOLERANCE = 0.0005
# A balance sheet's column heading stands far above its totals.
_HEADER_LINES = 30
_STATEMENT_LINES = 80


def _values(rest, money):
    """The row's cells in column order (None for a printed blank), or None when the line is not a data row."""
    rest = _WORDY_GROUP.sub(" ", _BRACKETED.sub(" ", _normalize_numbers(rest)))
    rest = re.sub(r"(\d)\s+%", r"\1%", re.sub(r"^\d{1,2}(?=\s)", " ", rest))
    tokens = rest.replace("( ", "(").replace(" )", ")").split()
    pattern = _MONEY_VALUE if money else _RATIO_VALUE
    start = next((i for i, t in enumerate(tokens) if pattern.match(t) or _BLANK.match(t)), None)
    if start is None or not all(_FOOTNOTE.match(t) for t in tokens[:start]):
        return None
    out = []
    for token in tokens[start:]:
        if _BLANK.match(token):
            out.append(None)
            continue
        m = pattern.match(token)
        if not m:
            return None
        value = float(m.group(2).replace(",", ""))
        out.append(-abs(value) if m.group(1) and m.group(3) else value)
    return out if len(out) >= 2 else None


def _join_wrapped(lines):
    """A label whose figures sit on the next line is one row ("Return on Capital Employed" / "48.55% ...")."""
    out = []
    i = 0
    while i < len(lines):
        line = lines[i]
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        if (not re.search(r"\d+\.\d|\d,\d", line) and re.match(r"^\s*\(?-?\d[\d,]*\.\d", nxt)
                and any(rx.match(line) for _k, rx, _m in _LABELS)):
            out.append(line + " " + nxt)
            out.append("")
            i += 2
            continue
        out.append(line)
        i += 1
    return out


def _march(year):
    return (year, 3, 31)


_COMPANY = re.compile(r"\b(?:Limited|Ltd)\b\.?", re.I)


def _names_a_company(lines):
    """A short heading line naming a company marks a listed-peer table, not the issuer's own."""
    return any(_COMPANY.search(x) and len(x) < 90 and not x.rstrip().endswith((".", ",")) for x in lines)


def _zip_years(lines, i, row_at):
    """A heading whose day-months sit on one line and whose years sit on a later one."""
    # "As at June As at March 31," over "30, 2026 2026 2025": the stub's day wrapped to the years.
    stub = re.search(r"\b(June|September|December)\b(?!\s*\d).*\bMarch\s*31\b", lines[i], re.I)
    if stub and i + 1 < row_at:
        wrapped = re.match(r"^\s*(30|31),\s+((?:20\d{2}\s*){2,})$", lines[i + 1])
        if wrapped:
            years = [int(y) for y in re.findall(r"20\d{2}", wrapped.group(2))]
            return [(years[0], _MONTHS[stub.group(1).lower()], int(wrapped.group(1)))] + [_march(y) for y in years[1:]]
    marks = list(_DAY_MONTH.finditer(lines[i]))
    dangling = [m for m in marks if not m.group(5)]
    if not dangling:
        return None
    for j in (i + 1, i + 2):
        if j < row_at and _YEARS_LINE.match(lines[j]):
            years = [int(y) for y in re.findall(r"20\d{2}", lines[j])]
            if len(years) != len(dangling):
                return None
            rest = iter(years)
            return [(int(m.group(5)) if m.group(5) else next(rest),
                     _MONTHS[(m.group(1) or m.group(4)).lower()], int(m.group(2) or m.group(3))) for m in marks]
    return None


def _header_columns(lines, row_at, count, reach):
    """The `count` period-end dates above `lines[row_at]`, in column order, or None."""
    top = max(0, row_at - reach)
    for i in range(row_at - 1, top - 1, -1):
        line = lines[i]
        # A company name between the header and the row means a comparison of companies.
        if re.search(r"\b(?:Limited|Ltd)\b", line) and not financial_ratios.period_tokens(line):
            return None
        near = " ".join(lines[max(top, i - 4):min(row_at, i + 5)])
        dates = [d for d, _l in financial_ratios.period_tokens(line)]
        zipped = _zip_years(lines, i, row_at)
        if zipped and len(zipped) == count:
            dates = zipped
        # "June 30, 2026 2026 2025 2024" under "year ended March 31": a stub, then bare fiscal years.
        if len(dates) == 1 and dates[0][1] != 3 and re.search(r"March\s*31|31\s*(?:st\s+)?March", near, re.I):
            tail = line[_STUB.search(line).end():] if _STUB.search(line) else ""
            if _YEARS_LINE.match(tail or "x"):
                dates = dates + [_march(int(y)) for y in re.findall(r"20\d{2}", tail)]
        if len(dates) == count - 1 and all(d[1] == 3 for d in dates):
            stubs = {(int(y), {"june": 6, "september": 9, "december": 12}[m.lower()], int(d))
                     for m, d, y in _STUB.findall(near)}
            stubs |= {(int(y), {"june": 6, "september": 9, "december": 12}[m.lower()], int(d))
                      for m, d, y in _STUB.findall(" ".join(
                          x.strip() for x in lines[max(top, i - 4):min(row_at, i + 5)]
                          if not financial_ratios.period_tokens(x)))}
            if len(stubs) == 1:
                dates = sorted(stubs) + dates if dates and dates[0] > dates[-1] else dates
        if len(dates) == count:
            if _names_a_company(lines[max(0, i - 6):i + 1]):
                return None
            descending = all(a > b for a, b in zip(dates, dates[1:]))
            ascending = all(a < b for a, b in zip(dates, dates[1:]))
            return dates if descending or ascending else None
    return None


def _rows(page_texts):
    """Every readable data row: (metric, period, value, basis, page, line number, quote)."""
    for page, text in page_texts:
        if not text or not re.search(r"20\d{2}", text):
            continue
        lines = _join_wrapped(text.split("\n"))
        basis = financial_ratios.statement_basis(text)
        unit = detect_unit_detail(text)[0]
        own_statement = bool(_OWN_STATEMENT.search(text)) and not _NOT_OWN_STATEMENT.search(text)
        for n, line in enumerate(lines):
            for key, rx, money in _LABELS:
                m = rx.match(line)
                if not m or (key == "nav" and _PRE_BONUS.search(line)) or (money and not own_statement):
                    continue
                # The statutory (Schedule III) ratio table defines ROE, ROCE and debt to equity differently
                # from the KPIs the issue discloses; mixing the two would refuse or misstate both.
                if _PRO_FORMA.search(" ".join(lines[max(0, n - _PRO_FORMA_REACH):n])):
                    continue
                if not money and _STATUTORY_ROW.search(" ".join(lines[max(0, n - 10):n + 11])):
                    continue
                if not money and _wrong_unit(key, line):
                    continue
                rest = line[m.end():].lstrip("”\"'’)")
                values = _values(rest, money)
                if values is None or (money and unit not in UNIT_CRORE):
                    continue
                columns = _header_columns(lines, n, len(values), _STATEMENT_LINES if money else _HEADER_LINES)
                if columns is None:
                    continue
                for period, value in zip(columns, values):
                    if value is None:
                        continue
                    if money:
                        value = value * UNIT_CRORE[unit]
                    yield key, period, value, basis, page, n, line.strip(), money


def _same(a, b, money):
    if money:
        return abs(a - b) <= max(abs(a), abs(b)) * MONEY_TOLERANCE + 0.006
    return abs(a - b) <= RATIO_TOLERANCE


def read_period_figures(page_texts):
    """{(period, basis): {metric: {value, page, quote, secondPage}}}, plus the refused cells.

    Money is in crore. `basis` is "consolidated", "standalone" or None; a row that states no basis
    counts for the stated one, so it can prove it but never makes a second set of its own.
    """
    seen = {}
    for key, period, value, basis, page, n, quote, money in _rows(page_texts):
        seen.setdefault((key, period), []).append((value, basis, page, n, quote, money))
    stated = {b for reads in seen.values() for _v, b, *_r in reads if b}
    figures, refused = {}, []
    for (key, period), reads in seen.items():
        bases = sorted(stated & {r[1] for r in reads}) or [None]
        for basis in bases:
            group = [r for r in reads if r[1] in (basis, None)]
            first = group[0]
            if any(not _same(first[0], r[0], r[5]) for r in group[1:]):
                refused.append((key, period, basis, "printed_values_differ"))
                continue
            if len({(r[2], r[3]) for r in group}) < 2:
                refused.append((key, period, basis, "printed_once"))
                continue
            figures.setdefault((period, basis), {})[key] = {
                "value": round(first[0], 2), "page": first[2], "quote": first[4],
                "secondPage": next(r[2] for r in group[1:] if (r[2], r[3]) != (first[2], first[3])),
            }
    return figures, refused


# A figure that cannot be true beside the balance sheet total is dropped with the total.
_BELOW_ASSETS = ("totalLiabilities", "totalBorrowing", "reserves")


# Same ranges the shared financial checks allow; a return on negative net worth means nothing.
_RATIO_BOUNDS = {"roe": (-100, 300), "ronw": (-100, 300), "roce": (-100, 300), "debtToEquity": (0, 1000)}
_PRE_BONUS = re.compile(r"(?:pre|before)[\s-]*bonus", re.I)


def _plausible(cells):
    negative_worth = "nav" in cells and cells["nav"]["value"] <= 0
    for key, (low, high) in _RATIO_BOUNDS.items():
        if key in cells and (negative_worth or not low <= cells[key]["value"] <= high):
            del cells[key]
    return cells


def _fits_balance_sheet(cells):
    assets = cells.get("totalAssets")
    if assets:
        for key in _BELOW_ASSETS:
            if key in cells and cells[key]["value"] > assets["value"] * 1.005:
                del cells["totalAssets"], cells[key]
                break
    return cells


def period_rows(page_texts):
    """The stored shape: one row per period, newest first. Consolidated wins over standalone."""
    figures, refused = read_period_figures(page_texts)
    by_period = {}
    for (period, basis), cells in figures.items():
        by_period.setdefault(period, {})[basis] = cells
    # Rows that state no basis belong to the same set as the stated one; consolidated wins.
    for period, sets in by_period.items():
        basis = next((b for b in ("consolidated", "standalone") if b in sets), None)
        by_period[period] = (basis, {**sets.get(None, {}), **sets.get(basis, {})})
    by_period = {p: (b, _plausible(_fits_balance_sheet(c))) for p, (b, c) in by_period.items()}
    rows = []
    for period in sorted((p for p in by_period if by_period[p][1]), reverse=True):
        basis, cells = by_period[period]
        year, month, day = period
        row = {
            "fiscalYear": year if month <= 3 else year + 1,
            "periodEnd": "%04d-%02d-%02d" % period,
            "partYear": (month, day) != (3, 31),
            "isConsolidated": None if basis is None else basis == "consolidated",
        }
        row.update({k: c["value"] for k, c in cells.items()})
        row["cells"] = {k: {"page": c["page"], "quote": c["quote"], "secondPage": c["secondPage"]}
                        for k, c in cells.items()}
        rows.append(row)
    return rows, refused

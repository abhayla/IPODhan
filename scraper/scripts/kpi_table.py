"""Per-period KPIs and balance-sheet lines, read from the document's own tables (document reading 4a).

A value is kept only when a SECOND row of the same document prints the same number for the same
period (decision_eps, row E-DOC-pr1), and no row prints a different one. Anything else stays blank:
a wrong figure on the page is worse than a missing one. EBITDA, ratios and totals are never computed.
"""
import itertools
import re
import sys

import financial_ratios
from extract_financials_pdf import _normalize_numbers, detect_unit_detail

# Label at the start of the line (after a list marker). "ROE/RoNW" names two measures and matches none.
_MARKER = r"^\s*(?:\(?\s*[a-z0-9]{1,3}\s*[).]\s+|\d{1,2}\s+|[-•]\s*)?"
_Q = "[\"'“”’‘]*"
RATIO_LABELS = {
    "roe": r"(?:return\s+on\s+(?:average\s+)?equity(?!\s*share)|roe\b(?!\s*/))",
    "ronw": r"(?:return\s+on\s+(?:average\s+)?net\s*worth|ronw\b(?!\s*/))",
    "roce": r"(?:return\s+on\s+(?:average\s+)?capital\s+employ(?:ed|ment)|roce\b)",
    # "Debt/equity", "Debt-to-equity", "Debt equity ratio"; "Net debt to equity" is another measure.
    "debtToEquity": (r"(?:(?:total\s+|gross\s+)?debt(?:\s*[-/]\s*|\s*-?\s*\bto\b\s*-?\s*|\s+)"
                     r"(?:total\s+)?equity(?!\s*share))"),
    "nav": r"(?:net\s+asset\s+value(?:\s*\(\s*nav\s*\))?\s*(?:\(nav\)\s*)?per\s+(?:equity\s+)?share|nav\s+per\s+(?:equity\s+)?share)",
}
MONEY_LABELS = {
    # The other side of the balance sheet states the same figure by identity, so it is a second place.
    "totalAssets": (r"(?:total\s+assets\b(?!\s*(?:and|&))"
                    r"|total\s+(?:equity\s+(?:and|&)\s+liabilities|liabilities\s+(?:and|&)\s+(?:total\s+)?equity))"),
    "totalLiabilities": r"total\s+liabilities\b(?!\s*(?:and|&))",
    "totalBorrowing": r"total\s+(?:borrowings?|debts?)\b(?!\s*(?:/|[-–]|to\s+)\s*(?:total\s+)?(?:equity|share|net))",
    "reserves": r"(?:other\s+equity|reserves?\s+(?:and|&)\s+surplus)\b(?!\s*as\s+per)",
    # The cash flow statement's closing line for operations, however the two directions are worded.
    "opCashFlow": (r"net\s+cash\s*(?:(?:in|out)?flows?)?(?:[\s/(),\[\]-]|generated|used|provided|utili[sz]ed|from\b|in\b|by\b|"
                   r"(?:in|out)flows?)*(?:the\s+)?operating\s+activit(?:y|ies)(?!\s*(?:before|prior))"),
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
    r"^(?:[*^#$]*\(\d{1,2}\)[*^#$]*|\d{1,2}|[*^#$:%]+|ratio|times|as|restated|per|in|rs\.?|inr|₹|million|lakhs?|crores?|x)$", re.I)
_BRACKETED = re.compile(r"\[[^\]]*[A-Za-z][^\]]*\]")

_STATUTORY_ROW = re.compile(r"trade\s+payables?\s+turnover|debt\s+service\s+coverage", re.I)
# A key financial indicators or indebtedness table may list the coverage ratio too. The statutory note is the one
# that also lists turnover ratios, or shows each ratio's numerator and denominator.
_TURNOVER = re.compile(r"(?:payables?|receivables?|inventory|capital)\s+turnover", re.I)
_NOTE_WORDING = re.compile(r"\bnumerator\b|\bdenominator\b|\bschedule\s+III\b", re.I)


def statutory_row(window, page_text):
    """True when the rows around this one are the Schedule III ratio note."""
    if not _STATUTORY_ROW.search(window):
        return False
    return bool(_TURNOVER.search(window) or _NOTE_WORDING.search(page_text))
# A return is kept only when it is printed as a percentage; a debt to equity printed as one is not.
_RETURNS = ("roe", "ronw", "roce")
_AS_MULTIPLE = re.compile(r"\btimes\b|\(x\)", re.I)
# Money is read only from the issuer's own statement or summary pages: a subsidiary's, associate's or
# joint venture's highlights, a component audit note or an insurance table print the same labels.
_OWN_STATEMENT = re.compile(
    r"statements?\s+of\s+(?:restated\s+)?(?:consolidated\s+|standalone\s+)?assets\s+and\s+liabilities|balance\s+sheet|"
    r"(?:summary|restated)[^\n]{0,60}(?:financial\s+(?:information|statements?|data)|assets\s+and\s+liabilities)", re.I)
_NOT_OWN_STATEMENT = re.compile(r"did\s+not\s+audit|Ind\s*AS\s*105|insured\s+assets", re.I)


# The cash flow line also sits on the statement of cash flows, which names neither side of the balance sheet.
_CASH_STATEMENT = re.compile(
    r"statements?\s+of\s+(?:restated\s+)?(?:consolidated\s+|standalone\s+)?cash\s*flows?|"
    r"(?:restated|summary)[^\n]{0,60}cash\s*flows?", re.I)


def _unsigned_outflow(label, values):
    """A row labelled only as money used, with no bracket or minus anywhere on it, does not show its direction."""
    text = label.lower()
    used = re.search(r"\bused\b|utili[sz]ed|outflow", text)
    # "from / (used in)" names both directions; "outflow from operating" and "used in from operating" do not.
    both = re.search(r"generated|provided|\binflow|\bfrom\b(?!\s*operating)", text)
    return all(v is None or v >= 0 for v in values) and bool(used) and not both


# A pro forma table restates the year as if an acquisition had already happened: not the year's figure.
_PRO_FORMA = re.compile(r"pro[\s-]*forma", re.I)
_PRO_FORMA_REACH = 45


def page_tails(page_texts):
    """{page number: its last lines}: a table that runs on keeps the heading printed a page earlier."""
    return {i: (text or "").split("\n")[-_PRO_FORMA_REACH:] for i, text in page_texts}


# What a table heading names. A data row or a sentence that only says "restated" ends no pro forma carry-over.
_HEADING_NOUN = re.compile(
    r"statements?|information|financials?|summary|indicators?|ratios?|assets|liabilit|profit|cash\s+flows?|results|\bbasis\b", re.I)
_SENTENCE_WORD = re.compile(r"\b(?:is|are|was|were|has|have|been|derived|prepared|refer|see)\b", re.I)


def _restated_heading(line):
    text = line.strip()
    first = next((c for c in text if c.isalpha()), "")
    return bool(
        len(text) <= 120 and first.isupper() and not text.endswith((".", ",", ";"))
        and re.search(r"restated", text, re.I) and not _PRO_FORMA.search(text)
        and not re.search(r"\d[.,]\d", text) and _HEADING_NOUN.search(text)
        and (text.endswith("below:") or not _SENTENCE_WORD.search(text)))


def _pro_forma(lines, n, before=()):
    """True when line `n` says pro forma itself, or sits under a pro forma heading on its page or at the
    end of the page before."""
    if _PRO_FORMA.search(" ".join(lines[max(0, n - _PRO_FORMA_REACH):n + 1])):
        return True
    carried = list(before)[-(_PRO_FORMA_REACH - n):] if n < _PRO_FORMA_REACH else []
    last = next((i for i in range(len(carried) - 1, -1, -1) if _PRO_FORMA.search(" ".join(carried[i:]))), None)
    return last is not None and not any(_restated_heading(x) for x in carried[last + 1:] + lines[:n])


def _wrong_unit(key, line):
    if key in _RETURNS:
        return "%" not in line or bool(_AS_MULTIPLE.search(line))
    return key == "debtToEquity" and "%" in line


_STUB = re.compile(r"\b(June|September|December)\s*(30|31),?\s*(20\d{2})", re.I)
_MONTH_NUMBER = {m: n for n, m in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_MONTH_LAST = {1: 31, 2: 28, 3: 31, 4: 30, 5: 31, 6: 30, 7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31}
# A month heading with its optional day and year: "March 31, 2025", "31st March", "September^".
_MONTH_MARK = re.compile(
    r"(?:\b(?P<d2>[0-2]?\d|3[01])(?:st|nd|rd|th)?\s+)?"
    r"\b(?P<month>January|February|March|May(?=\s*\d)|June|July|August|September|October|November|December)\b"
    # "30th September 31st March": a day written before the next month is that month's, never this one's.
    r"[\^*#]*(?:\s*(?P<d>3[01]|28|29)(?!\d|(?:st|nd|rd|th)\s+(?:January|February|March|April|May|June|July|"
    r"August|September|October|November|December)\b))?(?:\s*,?\s*(?P<y>20\d{2}))?", re.I)
# "30-06-2026 31-03-2026": month-end dates written with dashes.
_DASHED = re.compile(r"\b(30|31)-(0[369]|12|0?3)-(20\d{2})\b")

# Years alone, allowing one or two row-label words ("Particulars 2026 2025").
_YEARS_LINE = re.compile(r"^\s*(?:[A-Za-z]+\s+){0,2}(?:20\d{2}[*^]?\s*)+$")

UNIT_CRORE = {"millions": 0.1, "lakhs": 0.01, "crores": 1.0, "thousands": 0.0001}
# Printed precision differs between the two places (0.39 and 0.39x; 4,762.59 and 4,762.6).
RATIO_TOLERANCE = 0.011
MONEY_TOLERANCE = 0.0005
# A balance sheet's column heading stands far above its totals.
_HEADER_LINES = 30
_STATEMENT_LINES = 80


# Words saying which share count a per-share row used. Rows that differ on it print different figures
# and are refused as differing, so reading past the words never picks one.
_SHARE_BASIS = re.compile(
    r"\bbased\s+on\s+(?:the\s+)?(?:actual|weighted\s+average)\s+(?:number\s+of\s+)?(?:equity\s+)?shares?"
    r"(?:\s+outstanding)?", re.I)


# A column-letter formula printed beside a label: "E/D", "(C / D)".
_FORMULA_REF = re.compile(r"\(?\b[A-H]\s*/\s*[A-H]\b\)?")


def _values(rest, money):
    """The row's cells in column order (None for a printed blank), or None when the line is not a data row."""
    rest = _WORDY_GROUP.sub(" ", _BRACKETED.sub(" ", _normalize_numbers(rest)))
    rest = re.sub(r"\(\s*\)|\(\s*[A-Za-z][A-Za-z -]*(?=\s+-?\d)", " ", rest)
    rest = _SHARE_BASIS.sub(" ", rest)
    rest = re.sub(r"(?<=[A-Za-z])\(\d{1,2}\)", " ", rest)  # "ratio(2)": a footnote mark glued to the label
    rest = _FORMULA_REF.sub(" ", rest)
    rest = re.sub(r"(?<!\S)=(?!\S)", " ", rest)  # "(C) = (A+B)" leaves its equals sign behind
    rest = re.sub(r"(\d|\.\d+\))\s+%", r"\1%", re.sub(r"^\d{1,2}(?=\s)", " ", rest.strip()))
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
        # "Net Asset Value per 47.45 ..." with "Equity Share" wrapped under it.
        cut = re.match(r"^(.*\bper)\s+(\(?-?\d[\d,]*\.\d.*)$", line)
        tail = re.match(r"^\s*((?:equity\s+)?share\b)", nxt, re.I)
        if cut and tail:
            joined = "%s %s %s" % (cut.group(1), tail.group(1), cut.group(2))
            if any(rx.match(joined) for _k, rx, _m in _LABELS):
                out.append(joined)
                out.append("")
                i += 2
                continue
        out.append(line)
        i += 1
    return out


def _march(year):
    return (year, 3, 31)


_COMPANY = re.compile(r"\b(?:Limited|Ltd)\b\.?", re.I)
_COVER_NAME = re.compile(r"([A-Z][A-Z0-9&'.-]*(?:[ \t]+[A-Z0-9&'().-]+)*?)[ \t]+LIMITED\W*$")


def _name_key(text):
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower().replace("&", " and ")).split())


def _issuer_key(page_texts):
    """The issuer as the cover prints it in capitals. The most-named company can be a customer."""
    for _page, text in page_texts[:3]:
        for line in (text or "").split("\n"):
            m = _COVER_NAME.search(line.strip())
            if m and not re.search(r"\bPRIVATE$", m.group(1).strip()):
                key = _name_key(m.group(1))
                return key if " " in key else None
    return None


def _other_company(line, issuer):
    if not _COMPANY.search(line):
        return False
    rest = " %s " % _name_key(line)
    if issuer:
        # Only the whole name followed by its own suffix: a subsidiary "X Dalmia Limited" stays other.
        for suffix in ("limited", "ltd", "private limited", "pvt ltd"):
            rest = rest.replace(" %s %s " % (issuer, suffix), "  ")
    return " limited " in rest or " ltd " in rest


# A long line still names whose statement follows: "Balance sheet of <subsidiary> Limited as at ...".
_SHEET_OF = re.compile(
    r"(?:balance\s+sheet|financial\s+(?:statements?|information|data)|assets\s+and\s+liabilities)\s+of\s+[^\n]*?\b(?:limited|ltd)\b",
    re.I)


def _names_a_company(lines, issuer):
    """A short heading line naming another company marks a listed-peer table, not the issuer's own."""
    return any(_other_company(x, issuer) and (_SHEET_OF.search(x) or (len(x) < 90 and not x.rstrip().endswith((".", ","))))
               for x in lines)


# A year and the day printed before it on the same line ("31, 2025"); the day decides if it is a period end.
_YEAR_WITH_DAY = re.compile(
    r"(?:(?<![\d,.])(\d{1,2})(?!\d)(?:st|nd|rd|th)?\s*[,\s]\s*)?(?:(?<![\d,])|(?<=,))(20\d{2})(?!\d)")


def _zip_years(lines, i, row_at):
    """A heading whose months and years are split across lines, in column order.

    A month followed by its year on the same line keeps it; each other month takes the next year
    printed on the lines below, left to right.
    """
    marks = list(_MONTH_MARK.finditer(lines[i]))
    if not marks:
        return None
    spare = []
    wanted = sum(1 for m in marks if not m.group("y"))
    for j in range(i + 1, min(i + 4, row_at)):
        more = list(_MONTH_MARK.finditer(lines[j]))
        if more:
            if any(m.group("y") for m in more):
                return None
            # A wrapped second half of the same months ("30, 2026") carries no month name.
            marks_below = [m for m in more if not m.group("y")]
            if marks_below:
                return None
        spare += [(int(y), int(d) if d else None) for d, y in _YEAR_WITH_DAY.findall(lines[j])]
        if len(spare) >= wanted:
            break
    if len(spare) != wanted:
        return None
    rest = iter(spare)
    dates = []
    for m in marks:
        month = _MONTH_NUMBER[m.group("month")[:3].lower()]
        year, below = (int(m.group("y")), None) if m.group("y") else next(rest)
        day = m.group("d") or m.group("d2") or below
        if not day and not m.group("y") and re.match(r"[\^*#]*\s*\d{1,2}(?!\d)", lines[i][m.end():]):
            return None  # "April 1," is a first day, not a month end
        day = int(day) if day else _MONTH_LAST[month]
        if day not in (_MONTH_LAST[month], 29 if month == 2 else 0):
            return None
        dates.append((year, month, day))
    return dates


# Any month but March; "May" only with its day, as it is also a verb.
_OTHER_MONTHS = (r"(?:January|February|April|June|July|August|September|October|November|December"
                 r"|Jan|Feb|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec|May(?=\s+\d{1,2}\b)|(?<=\d\s)May|(?<=\dst\s)May)")
_PART_COLUMN = re.compile(
    r"\b(?:three|six|nine)[\s-]*months?\b|\bhalf[\s-]*year|\bquarter\b|\bstub\b|\b(?:H[12]|Q[1-4]|9M|6M|3M)\b"
    r"|\b%s\b" % _OTHER_MONTHS, re.I)
# Part-year marks `_PART_COLUMN` does not name: "HY 2025-26", "H.Y.", "1H FY26", "H1FY26", "9MFY26", "6 months". One column at a time.
_UNNAMED_PART = re.compile(
    r"(?<![A-Za-z0-9])(?:H\.Y\.|HYE|HY|Hy|1H|2H)(?![A-Za-z])|(?<![A-Za-z0-9])(?:H[12]|9M|6M|3M)(?=FY)"
    r"|(?<![A-Za-z0-9])[369][\s-]*[Mm]onths?(?=\s*(?:ended\s+)?(?:FY|F\.Y\.|Fiscal|20\d\d))")
# What may stand between such a mark and the year it belongs to.
_MARK_TO_YEAR = re.compile(r"[\s'\u2019.-]*(?:FY|F\.Y\.|Fiscal)?[\s'\u2019-]*", re.I)
# A title or a sentence that mentions a part year is no column heading. "As at and for the HY" is one.
_SENTENCE = re.compile(
    r"\b(?:are|is|was|were|below|above|given|shown|following|our|which|has|have|with)\b|\band\b(?!\s+(?:for|as|year)\b)",
    re.I)


_YEAR_LABEL = re.compile(r"(?<![A-Za-z])(?:FY|F\.Y\.|Fiscal)(?![A-Za-z])", re.I)
# A row of column headings ends in its last column; a sentence that names years runs on.
_ENDS_AS_COLUMN = re.compile(
    r"(?:(?:19|20)\d\d(?:-\d\d)?|FY\s*'?\d\d|(?<![A-Za-z])(?:FY|HY|H\.Y\.|1H|2H))(?:[\s*^#)]|\(\d\))*$")
# A figure with decimals. A dotted date ("30.09.2025") is not one.
_DECIMAL = re.compile(r"(?<![\d./-])\(?-?[\d,]*\d\.\d+\)?%?(?![\d./-])")


def _heads_columns(line, count):
    """A part-year mark on a row of column headings, not one a title or a sentence merely mentions. A row
    that carries `count` columns is a heading whatever its label says ("Profit and Loss HY ... FY ...")."""
    if not _UNNAMED_PART.search(line):
        return False
    if not _SENTENCE.search(line):
        return True
    columns = max(len(financial_ratios.period_tokens(line)),
                  len(_UNNAMED_PART.findall(line)) + len(_YEAR_LABEL.findall(line)))
    return columns >= count and bool(_ENDS_AS_COLUMN.search(line))


def _mark_heads_table(above, below, count):
    """A heading row around a table names a part year. A row of figures is no heading, and ends the headings."""
    def figures(line):
        return len(_DECIMAL.findall(line)) >= 2
    rows = [l for l in above if not figures(l)] + list(itertools.takewhile(lambda l: not figures(l), below))
    return any(_heads_columns(l, count) for l in rows)


# A column of a part year: it holds no full year's figure.
PART_PERIOD = False


def _part_year_columns(line, count):
    """`count` column dates with PART_PERIOD where a part-year mark stands before a bare year, or None."""
    tokens = financial_ratios.period_tokens(line)
    if len(tokens) != count:
        return None
    out, at = [], 0
    for date, label in tokens:
        start = line.find(label, at)
        if start < 0:
            return None
        lead = line[at:start]
        marked = any(_MARK_TO_YEAR.fullmatch(lead[m.end():]) for m in _UNNAMED_PART.finditer(lead)) \
            or bool(_UNNAMED_PART.match(label))
        out.append(PART_PERIOD if marked and date[1] == 3 and not _MONTH_MARK.search(label) else date)
        at = start + len(label)
    return out


_LONE_STUB = re.compile(r"^\s*(June|September|December)\s+(30|31),\s*$", re.I)


_DATED_STUB_LINE = re.compile(r"^\s*(June|September|December)\s+(30|31),\s*(20\d{2})\s*[*^#]*\s*$", re.I)


def _lone_stub(lines, low, high):
    """"December 31," alone on a line with its bare year a line or two below: a wrapped part-year heading."""
    found = []
    for j in range(low, high):
        m = _LONE_STUB.match(lines[j])
        if not m:
            continue
        years = [x.strip() for x in lines[j + 1:j + 3] if re.match(r"^\s*20\d{2}\s*$", x)]
        if len(years) == 1:
            found.append((int(years[0]), _MONTH_NUMBER[m.group(1)[:3].lower()], int(m.group(2))))
    return found[0] if len(found) == 1 else None


def _fiscal_years(lines, i, top):
    """"2026 2025 2024" under a "Fiscal" heading that names no other month."""
    if not _YEARS_LINE.match(lines[i]):
        return None
    near = " ".join(lines[max(top, i - 4):i])
    if not re.search(r"\bfiscals?\b|\bfinancial\s+year\b", near, re.I) or _MONTH_MARK.search(near):
        return None
    return [_march(int(y)) for y in re.findall(r"20\d{2}", lines[i])]


_STUB_DATE = re.compile(r"\b(June|September|December)\s+(30|31)\b", re.I)


def _stubs_then_march(lines, i, top):
    """"2026 2025 2026 2025 2024" under "September 30 ... March 31": two part periods, then the fiscal years."""
    if not _YEARS_LINE.match(lines[i]):
        return None
    years = [int(y) for y in re.findall(r"20\d{2}", lines[i])]
    rises = [n for n in range(1, len(years)) if years[n] >= years[n - 1]]
    if len(rises) != 1 or rises[0] < 2 or len(years) - rises[0] < 2:
        return None
    near = " ".join(lines[max(top, i - 4):i])
    stubs = {(m.lower(), int(d)) for m, d in _STUB_DATE.findall(near)}
    march = re.search(r"\bMarch\s+31\b", near, re.I)
    if len(stubs) != 1 or not march or _STUB_DATE.search(near).start() > march.start():
        return None
    month, day = stubs.pop()
    number = {"june": 6, "september": 9, "december": 12}[month]
    parts, fiscals = years[:rises[0]], years[rises[0]:]
    # Each group steps back one year at a time and the part years come after the newest fiscal year.
    if any(a - b != 1 for group in (parts, fiscals) for a, b in zip(group, group[1:])) \
            or (parts[0], number, day) <= _march(fiscals[0]):
        return None
    return [(y, number, day) for y in parts] + [_march(y) for y in fiscals]


def _header_columns(lines, row_at, count, reach, issuer):
    """The `count` period-end dates above `lines[row_at]`, in column order, or None."""
    top = max(0, row_at - reach)
    for i in range(row_at - 1, top - 1, -1):
        line = lines[i]
        # A company name between the header and the row means a comparison of companies.
        if _other_company(line, issuer) and not financial_ratios.period_tokens(line):
            return None
        near = " ".join(lines[max(top, i - 4):min(row_at, i + 5)])
        marked = _part_year_columns(line, count) if _UNNAMED_PART.search(line) else None
        if marked and PART_PERIOD in marked:
            full = [d for d in marked if d is not PART_PERIOD]
            if not full or any(d[1] != 3 for d in full) \
                    or _mark_heads_table(lines[max(top, i - 2):i], lines[i + 1:row_at], count) \
                    or _PART_COLUMN.search(" ".join(lines[max(top, i - 2):row_at])) \
                    or _names_a_company(lines[max(0, i - 6):i + 1], issuer) \
                    or not (all(a > b for a, b in zip(full, full[1:])) or all(a < b for a, b in zip(full, full[1:]))):
                return None
            return marked
        dates = [d for d, _l in financial_ratios.period_tokens(line)]
        if not dates:
            dates = [(int(y), int(m), int(d)) for d, m, y in _DASHED.findall(line)]
        zipped = _zip_years(lines, i, row_at)
        if zipped and len(zipped) == count:
            dates = zipped
        # "January 31, Fiscal 2025 Fiscal 2024 Fiscal 2023" over "2026": the stub year wrapped.
        own = [d for d, _l in financial_ratios.period_tokens(line)]
        if zipped and len(zipped) == 1 and len(own) == count - 1 and own == sorted(own, reverse=True) \
                and zipped[0] > own[0]:
            dates = zipped + own
        # "... Three months ended Fiscal 2026 Fiscal 2025 Fiscal 2024" over "June 30, 2026" alone on its line.
        under = _DATED_STUB_LINE.match(lines[i + 1]) if i + 1 < row_at else None
        if under and _PART_COLUMN.search(line) and len(dates) == count - 1 and all(d[1] == 3 for d in dates) \
                and dates == sorted(dates, reverse=True):
            stub = (int(under.group(3)), _MONTH_NUMBER[under.group(1)[:3].lower()], int(under.group(2)))
            if stub > dates[0]:
                return [stub] + dates
        lone = _lone_stub(lines, max(0, i - 3), min(row_at, i + 5))
        if lone and len(dates) == count - 1 and all(d[1] == 3 for d in dates) \
                and dates == sorted(dates, reverse=True) and lone > dates[0]:
            dates = [lone] + dates
        fiscal = _fiscal_years(lines, i, top)
        if fiscal and len(fiscal) == count:
            dates = fiscal
        grouped = _stubs_then_march(lines, i, top)
        if grouped:
            # The columns are not in date order (each group is), so no later check applies.
            return grouped if len(grouped) == count else None
        # "March 31," over "June 30, 2026 March 31, 2025 ..." over "2026": columns run in date order,
        # so the wrapped March year has one place.
        if len(dates) == count - 1 and i + 1 < row_at and 0 < i and re.match(r"^\s*20\d{2}\s*$", lines[i + 1]) \
                and re.match(r"^\s*March\s+31,\s*$", lines[i - 1]):
            wrapped = _march(int(lines[i + 1].strip()))
            if wrapped not in dates and dates == sorted(dates, reverse=True):
                dates = sorted(dates + [wrapped], reverse=True)
        # "June 30, 2026 2026 2025 2024" under "year ended March 31": a stub, then bare fiscal years.
        if len(dates) == 1 and dates[0][1] != 3 and re.search(r"March\s*31|31\s*(?:st\s+)?March|\bFiscals?\b", near, re.I):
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
        # One cell fewer than a heading that has a part-year column: stop, a table higher up is not its heading.
        if len(dates) == count + 1 and any(d[1] != 3 for d in dates):
            return None
        if len(dates) == count:
            # Only fiscal years, with a part period named at the heading or between it and the row: the row is a
            # cell short (wrapped), or these years head a table above, and every figure would move a column.
            if all(d[1] == 3 for d in dates) and _PART_COLUMN.search(" ".join(lines[max(top, i - 2):row_at])):
                return None
            if all(d[1] == 3 for d in dates) and (
                    _UNNAMED_PART.search(line) or _mark_heads_table(lines[max(top, i - 2):i], lines[i + 1:row_at], count)):
                return None
            if _names_a_company(lines[max(0, i - 6):i + 1], issuer):
                return None
            descending = all(a > b for a, b in zip(dates, dates[1:]))
            ascending = all(a < b for a, b in zip(dates, dates[1:]))
            return dates if descending or ascending or _stubs_then_march_years(dates) else None
    return None


def _stubs_then_march_years(dates):
    """Columns in the order "June 2026, June 2025, March 2026, March 2025, March 2024": the part year
    and its comparative, then the fiscal years, each group newest first."""
    stubs = [d for d in dates if d[1] != 3]
    years = dates[len(stubs):]
    if len(stubs) != 2 or len(years) < 2 or dates[:2] != stubs:
        return False
    (first, second), newest = stubs, years[0]
    return (first[1:] == second[1:] and first[0] - second[0] == 1 and first > newest
            and all(a[0] - b[0] == 1 for a, b in zip(years, years[1:])))


# "Basis for Issue Price" lists RoNW and NAV with the years down the side and, often, a weight.
_DOWN_HEADING = {
    "ronw": re.compile(r"return\s+on\s+net\s*-?\s*worth|\bronw\b", re.I),
    "nav": re.compile(r"net\s+asset\s+value|\bnav\b", re.I),
}
_DOWN_ROW = re.compile(
    r"^\s*(?:(?:as\s+(?:on|at|of)|(?:for\s+the\s+)?(?:fiscal(?:\s+year)?|financial\s+year|year(?:/period)?\s+ended(?:\s+on)?|"
    r"period\s+ended)|f\.?y\.?)\s*)?(?P<period>(?:(?:January|February|March|May|June|July|August|September|October|"
    r"November|December)\s+\d{1,2}\s*,?\s*)?20\d{2}(?:-\d{2})?)\s*[*^#]*\s+"
    r"(?P<value>\(?-?\d[\d,]*\.\d+\s*%?\)?)\s*[*^#]*(?:\s+[1-9])?\s*$", re.I)
_DOWN_REACH = 14
# A heading of any other measure between the row and its own heading means the column is that measure.
_OTHER_MEASURE = re.compile(
    r"\b(?:eps|earnings?\s+per|return\s+on\s+(?:average\s+)?(?:equity|capital|assets)|roe|roce|price[\s/-]*(?:to[\s-]*)?(?:earnings?|book)|"
    r"p\s*/\s*[eb]|p\.\s*/?\s*e|e\.p\.s|ebitda|margin|debt|peer|current\s+ratio|quick\s+ratio|capital\s+employed)\b", re.I)
# A bracket holding a word narrows a total ("Segment A", "net of cash", "NC"); a unit or "(A+B)" does not.
_BRACKETS = re.compile(r"(?:[\s*^#]*[(\[][^)\]]*[)\]])+")
_BRACKET_UNITS = re.compile(r"₹|\b(?:rs|inr|in|amount|lakhs?|lacs?|crores?|millions?|[ivx]+)\b", re.I)


def _narrowed(rest):
    found = _BRACKETS.match(rest)
    return bool(found) and bool(re.search(r"[A-Za-z]{2,}", _BRACKET_UNITS.sub("", found.group(0))))




def _down_rows(lines, issuer):
    """(metric, period, value, line number) for a table whose rows are periods."""
    for n, line in enumerate(lines):
        m = _DOWN_ROW.match(line)
        if not m:
            continue
        period = [d for d, _l in financial_ratios.period_tokens(line)]
        if len(period) != 1:
            continue
        # The nearest heading above says which measure the column is.
        for j in range(n - 1, max(0, n - _DOWN_REACH) - 1, -1):
            if _OTHER_MEASURE.search(lines[j]) or _other_company(lines[j], issuer):
                break
            named = [k for k, rx in _DOWN_HEADING.items() if rx.search(lines[j])]
            if named:
                # The same unit rule as a row across: a return needs its percent sign, on the row or its heading.
                if len(named) == 1 and not _wrong_unit(named[0], " ".join(lines[j:n + 1])) and not (
                        named[0] == "nav" and any(_PRE_BONUS.search(x) for x in lines[max(0, j - 1):n + 1])):
                    value = _values("%s %s" % (m.group("value"), m.group("value")), False)
                    if value:
                        yield named[0], period[0], value[0], n
                break


def _balance_totals(lines):
    """The two "TOTAL" rows of a balance sheet: equal figures, one closing each of its two sides.

    A note or segment table can also print two equal "Total" rows, so both side headings are required
    and the rows must fall one under each.
    """
    sides = [n for n, x in enumerate(lines) if _SIDE_HEADING.match(x)]
    kinds = {"assets" if "liabilit" not in lines[n].lower() else "liabilities" for n in sides}
    if kinds != {"assets", "liabilities"}:
        return
    found = {}
    for n, line in enumerate(lines):
        m = _BARE_TOTAL.match(line)
        if m:
            values = _values(line[m.end():], True)
            if values:
                found.setdefault(tuple(values), []).append(n)
    for values, at in found.items():
        if len(at) == 2 and any(at[0] < n < at[1] for n in sides):
            for n in at:
                yield n, list(values)


# "ASSETS", "II. ASSETS", "EQUITY AND LIABILITIES:", "A) EQUITY AND LIABILITIES" alone on a line.
_SIDE_HEADING = re.compile(
    r"^\s*(?:\(?[ivxab0-9]{1,3}\s*[).]?\s+)?(?:assets|(?:equity|shareholders?.?\s+funds?)\s+(?:and|&)\s+liabilit\w*)\s*:?\s*$",
    re.I)


_BARE_TOTAL = re.compile(r"^\s*total(?:\s*\([^)]*\))?(?=\s+\(?-?\d)", re.I)


_CAPITALISATION = re.compile(r"capitali[sz]ation", re.I)
_PRE_OFFER = re.compile(r"\bpre[\s-]*(?:issue|offer)\b", re.I)
# The pre-offer column is the first figure; the adjusted column beside it is "[●]" or another figure.
_CAP_TOTAL = re.compile(
    _MARKER + r"total\s+(?:borrowings?|debts?)\b(?:\s*\([^()]*(?:\([^()]*\))?[^()]*\)|\s*[+=])*\s+(\d[\d,]*(?:\.\d+)?)\s", re.I)
_BORROWING_PART = re.compile(
    _MARKER + r"(?:(long|short)[\s-]*term\s+|(non[\s-]*current|current)\s+)?borrowings?\b", re.I)


def _page_unit(text):
    # "(₹ million)": the rupee glyph between the bracket and the word hides the unit from the detector.
    return detect_unit_detail(re.sub(r"[`₹]", " ", text))[0]


# A heading naming one set of accounts ("Based on Restated Standalone Financial Statement"); a note
# saying "consolidated / standalone" names neither.
_HEADING_START = re.compile(
    r"\s*(?:(?:annexure|note)\b[\s:.ivxl\d–-]{0,14})?(?:notes?\s+forming|restated|summary|statements?\b|based\s+on|"
    r"(?:consolidated|standalone)\b)", re.I)
_BASIS_HEADING = re.compile(r"\b(?:restated|statements?\s+of|based\s+on|financial\s+statements?)\b", re.I)


def _basis_at(lines, n):
    """The set of accounts the nearest heading above `lines[n]` names, else None. A sentence that
    merely mentions consolidated statements is no heading."""
    for line in reversed(lines[:n + 1]):
        cons, alone = re.search(r"\bconsolidated\b", line, re.I), re.search(r"\bstandalone\b", line, re.I)
        if bool(cons) != bool(alone) and len(line) < 120 and _BASIS_HEADING.search(line) and _is_heading(line):
            return "consolidated" if cons else "standalone"
    return None


def _is_heading(line):
    letters = [c for c in line if c.isalpha()]
    return bool(_HEADING_START.match(line)) or sum(c.isupper() for c in letters) > 0.8 * len(letters)


# The "Our Subsidiary" section prints the subsidiary's own figures under the same labels.
_SUBSIDIARY_SECTION = re.compile(
    r"(?:accumulated\s+profits?\s+or\s+losses|common\s+pursuits|business\s+interest)[^.]{0,120}\bsubsidiar", re.I)


def _subsidiary_page(text):
    return bool(_SUBSIDIARY_SECTION.search(re.sub(r"\s+", " ", text)))


# "16a", "VII", "IV-5", "Annexure IV, Note 5": the note reference between a label and its figures.
_NOTE_REF = re.compile(
    r"^\s*(?:(?:annexure\s*[-–]?\s*[ivxl\d]+\s*,?\s*)?note\s*(?:no\.?\s*)?\d{1,2}[a-z]?\s+"
    r"|(?:\d{1,2}[a-z]?|\d\.\d{1,2}|[A-Z]|[IVX]{1,4}(?:-\d{1,2})?)\s+(?=[\d(-]))", re.I)
# "1 43.40", "3 ,437.18": the text layer splits a figure after its first digit.
_SPLIT_FIGURE = re.compile(r"(?<![\d,.])(\d) (?=,\d{3}|\d{0,2},\d{3}|\d{1,3}\.\d\d(?!\d))")
# Two printed figures are the same figure only to their own printed precision.
_EXACT = 0.002
_STUB_MONTH = re.compile(r"\b(june|septembe(?:\s*r)?|december)(?![a-z])", re.I)


def _borrowing_values(rest):
    return _values(_SPLIT_FIGURE.sub(r"\1", _NOTE_REF.sub(" ", rest, count=1)), True)


def _stub_then_years(lines, row_at, count):
    """A balance sheet heading wrapped over several lines: one part-year column, then March year ends.
    Read only when the years printed in the heading are exactly `count` and run back one by one."""
    first = next((i for i in range(row_at) if re.search(r"\d[.,]\d\d", lines[i])), row_at)
    starts = [i for i in range(first) if re.search(r"particulars|as\s+at|period\s+ended", lines[i], re.I)]
    if not starts:
        return None
    head = " ".join(lines[max(0, starts[0] - 3):first])
    months = {m[:3].lower() for m in _STUB_MONTH.findall(head)}
    years = [int(y) for y in re.findall(r"\b20\d{2}\b", head)]
    if len(months) != 1 or not re.search(r"march", head, re.I) or len(years) != count or count < 2:
        return None
    rest = years[1:]
    if years[0] < rest[0] or any(a - b != 1 for a, b in zip(rest, rest[1:])):
        return None
    month = {"jun": 6, "sep": 9, "dec": 12}[months.pop()]
    return [(years[0], month, 31 if month == 12 else 30)] + [_march(y) for y in rest]


# "30-09-26 31-03-26": a heading of quarter ends written with two-digit years.
_SHORT_DATE = re.compile(r"(?<![\d.,-])(30|31)-(03|06|09|12)-(2\d)(?![\d-])")


def _short_dates(lines, row_at, count):
    for line in reversed(lines[:row_at]):
        found = _SHORT_DATE.findall(line)
        if found:
            dates = [(2000 + int(y), int(m), int(d)) for d, m, y in found]
            return dates if len(dates) == count else None
    return None


def _columns(lines, row_at, count, issuer):
    return (_header_columns(lines, row_at, count, _STATEMENT_LINES, issuer)
            or _stub_then_years(lines, row_at, count) or _short_dates(lines, row_at, count))


def _borrowing_sums(page_texts, issuer):
    """Long-term plus short-term borrowings off one balance sheet. It confirms or refutes a printed
    total; it is never published on its own."""
    for page, text in page_texts:
        if not text or not _OWN_STATEMENT.search(text) or _NOT_OWN_STATEMENT.search(text):
            continue
        # A capitalisation table's own two rows are the same table as its total, not a second place.
        if (_CAPITALISATION.search(text) and _PRE_OFFER.search(text)) or _subsidiary_page(text):
            continue
        unit = _page_unit(text)
        if unit not in UNIT_CRORE:
            continue
        lines = text.split("\n")
        parts = []
        for n, line in enumerate(lines):
            m = _BORROWING_PART.match(line)
            if not m:
                continue
            values = _borrowing_values(line[m.end():])
            if values:
                columns = _columns(lines, n, len(values), issuer) or [None] * len(values)
                parts.append((n, line.strip(), columns, values, bool(m.group(1) or m.group(2))))
        # Exactly the non-current row and the current row, over the same columns. A page that names
        # them so may also carry a note table of bare "Borrowings" rows, which is not the pair.
        parts = [x for x in parts if x[4]] or parts
        if len(parts) != 2 or parts[0][2] != parts[1][2]:
            continue
        (n, first, columns, a, _), (_n, second, _c, b, _) = parts
        basis = _basis_at(lines, n)
        for period, x, y in zip(columns, a, b):
            # A table that deducts the borrowings prints them in brackets; it is no balance sheet column.
            if period is not PART_PERIOD and (x is not None or y is not None) and min(x or 0, y or 0) >= 0:
                value = ((x or 0) + (y or 0)) * UNIT_CRORE[unit]
                yield "totalBorrowing", period, value, basis, page, n, first + " + " + second, True, True


# The date a capitalisation statement gives for its own pre-offer column.
_CAP_DATE = re.compile(
    r"(?:(?:capitali[sz]ation[^.]{0,250}?|pre[\s-]*(?:issue|offer)[^.]{0,60}?)\bas\s+(?:at|on|of),?"
    r"(?:\s+(?:adjusted\s+for\s+the|post[\s-]*(?:issue|offer)))?"
    r"|capitali[sz]ation[^.]{0,250}?\bperiod\s+ended)\s+"
    r"(?P<date>(?:\d{1,2}\s*(?:st|nd|rd|th)?\s+)?(?:january|february|march|april|may|june|july|august|"
    r"september|october|november|december)\s*(?:\d{1,2}(?!\d))?\s*,?\s*20\d{2})", re.I)


def _capitalisation_totals(page_texts, sums=()):
    """The total borrowings a capitalisation statement prints for the date before the offer.

    Its date comes from the balance sheet column that adds up to it, else from the statement's own
    "as at" words, never from any other date on the page. With neither it is not read.
    """
    for page, text in page_texts:
        if not text or not (_CAPITALISATION.search(text) and _PRE_OFFER.search(text)) or _subsidiary_page(text):
            continue
        unit = _page_unit(text)
        if unit not in UNIT_CRORE:
            continue
        lines = text.split("\n")
        for n, line in enumerate(lines):
            m = _CAP_TOTAL.match(_normalize_numbers(line) + " ")
            if not m:
                continue
            value = float(m.group(1).replace(",", "")) * UNIT_CRORE[unit]
            basis = _basis_at(lines, n)
            dates = {s[1] for s in sums if s[1] is not None and abs(s[2] - value) <= _EXACT
                     and (basis is None or s[3] in (basis, None))}
            if len(dates) != 1:
                stated = _CAP_DATE.search(re.sub(r"\s+,", ",", " ".join(lines[:n])))
                dates = {d for d, _l in financial_ratios.period_tokens(stated.group("date"))} if stated else set()
            # An undated total is never published, but it still says which accounts the filing has.
            yield ("totalBorrowing", dates.pop() if len(dates) == 1 else None, value, basis, page, n,
                   line.strip(), True, False)


# Other names a filing gives the same total. Read only through _confirmed_totals, which needs the balance
# sheet's two rows to add up to the figure, so a net, gross-of-leases or part total never passes.
_OTHER_TOTAL = (r"(?:add\s*:\s*total\s+debt|gross\s+(?:debt|borrowings?)|total\s+fund[\s-]*based\s+borrowings?"
                r"|debt(?=\s*(?:\(\s*[a-z]\s*\)\s*|lakhs\s+)?\d))")
# A footnote mark or the unit printed between the label and its figures.
_LABEL_TAIL = re.compile(
    r"^\s*(?:\*+|\(\s*[0-9a-z]{1,3}\s*\))?\s*(?:\(?\s*(?:(?:₹|rs\.?)\s*)?(?:in\s+)?"
    r"(?:lakhs?|lacs|millions?|crores?)(?![a-z])\s*\)?)?", re.I)


# Rows this near the top of a page can belong to a table headed on the page before.
_CARRIED_ROWS = 12


def _confirmed_totals(page_texts, issuer, sums):
    """A total borrowings row on a page that is no statement (a KPI or indebtedness table) counts only
    when the balance sheet's two borrowing rows add up to it exactly."""
    tails = page_tails(page_texts)
    rx = re.compile(_MARKER + "(?:" + MONEY_LABELS["totalBorrowing"] + "|" + _OTHER_TOTAL + ")", re.I)
    for page, text in page_texts:
        if not text or _subsidiary_page(text):
            continue
        unit = _page_unit(text)
        if unit not in UNIT_CRORE:
            continue
        lines = _join_wrapped(text.split("\n"))
        before = tails.get(page - 1, ())
        for n, line in enumerate(lines):
            m = rx.match(line)
            if not m or _narrowed(line[m.end():]) or _pro_forma(lines, n, before):
                continue
            values = _values(_SPLIT_FIGURE.sub(r"\1", _LABEL_TAIL.sub("", line[m.end():].lstrip("”\"'’)"))), True)
            columns = values and _columns(lines, n, len(values), issuer)
            carried = bool(values) and not columns and n < _CARRIED_ROWS
            if carried:
                # The table runs over from the page before, which holds its heading. Only a figure the
                # balance sheet adds up to for the same date is kept below, so a wrong heading files nothing.
                columns = _columns(list(before) + lines, len(before) + n, len(values), issuer)
            if not columns:
                continue
            basis = _basis_at(lines, n)
            for period, value in zip(columns, values):
                if value is None:
                    continue
                value = value * UNIT_CRORE[unit]
                # A carried heading needs the sheet to name the same date: an undated sheet cannot check it.
                dates = (period,) if carried else (period, None)
                bases = {s[3] for s in sums if s[1] in dates and abs(s[2] - value) <= _EXACT}
                if bases:
                    # A row naming no set of accounts takes the set of the sheet that adds up to it.
                    named = basis or (next(iter(bases)) if len(bases) == 1 else None)
                    yield "totalBorrowing", period, value, named, page, n, line.strip(), True, False


# "2 Debt-to-equity ratio Total debt Total equity Times 1,933.50 2,941.87 0.66": the statutory note
# prints both legs of the ratio beside it.
_NOTE_RATIO = re.compile(
    _MARKER + RATIO_LABELS["debtToEquity"]
    + r"[^\d]*?\s(\d[\d,]*(?:\.\d+)?)\s+(\d[\d,]*(?:\.\d+)?)\s+(\d+\.\d+)(?=\s|$)", re.I)
_TOTAL_EQUITY = re.compile(_MARKER + r"total\s+equity\b(?!\s*(?:and\b|&|\+))", re.I)


def _sheet_equity(page_texts, issuer):
    """(period, total equity in crore) off the issuer's own balance sheet pages."""
    for _page, text in page_texts:
        if not text or not _OWN_STATEMENT.search(text) or _NOT_OWN_STATEMENT.search(text) or _subsidiary_page(text):
            continue
        unit = _page_unit(text)
        if unit not in UNIT_CRORE:
            continue
        lines = text.split("\n")
        for n, line in enumerate(lines):
            m = _TOTAL_EQUITY.match(line)
            if not m or _narrowed(line[m.end():].replace("(A)", "")):
                continue
            values = _borrowing_values(line[m.end():])
            columns = values and _columns(lines, n, len(values), issuer)
            for period, value in zip(columns or (), values or ()):
                if value is not None:
                    yield period, value * UNIT_CRORE[unit]


def _note_ratios(page_texts):
    """{(period, basis): cell}: a debt to equity the statutory note prints, taken only when its own two legs
    are the balance sheet's borrowings (long plus short term) and total equity for one date, and divide to it."""
    issuer = _issuer_key(page_texts)
    notes = []
    for page, text in page_texts:
        unit = text and _page_unit(text)
        if unit not in UNIT_CRORE:
            continue
        for line in text.split("\n"):
            m = _NOTE_RATIO.match(_SPLIT_FIGURE.sub(r"\1", line))
            if m:
                debt, equity, ratio = (float(x.replace(",", "")) for x in m.groups())
                if equity and abs(debt / equity - ratio) <= 0.005 + 1e-9:
                    notes.append((debt * UNIT_CRORE[unit], equity * UNIT_CRORE[unit], ratio, page, line.strip()))
    if not notes:
        return {}
    sums = list(_borrowing_sums(page_texts, issuer))
    equities = list(_sheet_equity(page_texts, issuer))
    consolidated = any(s[3] == "consolidated" for s in sums)
    found = {}
    for debt, equity, ratio, page, quote in notes:
        proofs = {(s[1], s[3]): s[4] for s in sums
                  if s[1] is not None and abs(s[2] - debt) <= _EXACT and not (consolidated and s[3] == "standalone")
                  and any(p == s[1] and abs(v - equity) <= _EXACT for p, v in equities)}
        if len({period for period, _basis in proofs}) != 1:
            continue
        for (period, basis), sheet_page in proofs.items():
            found.setdefault((period, basis), []).append(
                {"value": ratio, "page": page, "quote": quote, "secondPage": sheet_page})
    return {k: c[0] for k, c in found.items() if len({x["value"] for x in c}) == 1}


def _borrowing_figures(reads):
    """{(period, basis): cell} and refusals for total borrowings.

    Definition: long-term plus short-term borrowings off the balance sheet. A printed total that those
    two rows add up to exactly stands, whatever another table prints. Consolidated wins over
    standalone, and a standalone balance sheet never confirms a figure where a consolidated one exists.
    Without the two rows, the total must be printed the same in two places.
    """
    sums = [r for r in reads if r[8]]
    # A total read from word positions outside the statements counts when the balance sheet's own two
    # rows add up to it exactly, the same rule as for a text read (OD-333 (3)).
    sheet = [r for r in sums if not isinstance(r[5], tuple) and r[1] is not None]
    proven = [r for r in sums if isinstance(r[5], tuple)
              and any(s[1] == r[1] and s[3] in (r[3], None) and abs(s[2] - r[2]) <= _EXACT for s in sheet)]
    totals = [r for r in reads if not r[8] and r[1] is not None] + proven
    sums = [r for r in sums if r not in proven]
    consolidated_filing = any(r[3] == "consolidated" for r in reads)
    figures, refused = {}, []
    for period in sorted({r[1] for r in totals}):
        here = [r for r in totals if r[1] == period]
        dated = [r for r in sums if r[1] == period]
        stated = {r[3] for r in here + dated}
        basis = next((b for b in ("consolidated", "standalone") if b in stated), None)
        if consolidated_filing:
            basis = "consolidated"
        own = [r for r in here if r[3] in (basis, None)]
        if not own:
            continue
        allowed = (basis, None) if basis else (None,)
        confirming = [r for r in sums if r[1] in (period, None) and r[3] in allowed]
        # A debt note's own two rows are the same table as the total under them, not a second place.
        matched = [(t, c) for t in own for c in confirming if t[4] != c[4] and abs(t[2] - c[2]) <= _EXACT]
        values = sorted({round(t[2], 2) for t, _c in matched})
        if len(values) == 1:
            first, second = matched[0][0], matched[0][1][4]
        elif values:
            refused.append(("totalBorrowing", period, basis, "printed_values_differ"))
            continue
        elif confirming:
            refused.append(("totalBorrowing", period, basis, "balance_sheet_differs"))
            continue
        elif any(abs(r[2] - own[0][2]) > _EXACT for r in own[1:]):
            refused.append(("totalBorrowing", period, basis, "printed_values_differ"))
            continue
        elif _places([(r[2], r[3], r[4], r[5]) for r in own]) < 2:
            refused.append(("totalBorrowing", period, basis, "printed_once"))
            continue
        else:
            first = own[0]
            second = next((r[4] for r in own if r[4] != first[4]), first[4])
        figures[(period, basis)] = {
            "value": round(first[2], 2), "page": first[4], "quote": first[6], "secondPage": second,
        }
    return figures, refused


# An industry report's own analysis of figures the company handed it, not the restated ones.
_UNRESTATED_SOURCE = re.compile(
    r"source\s*:\s*audited\s+financials?\s+(?:as\s+)?provided\s+by\s+the\s+company", re.I)
# "Net Asset Value ... after giving effect to bonus": the NAV row beside it is the one before the bonus.
_NAV_AFTER_BONUS = re.compile(
    r"(?:net\s+asset\s+value|\bnav\b).{0,200}?after\s+giving\s+effect\s+to\s+(?:the\s+)?bonus", re.I | re.S)
_SAYS_BONUS = re.compile(r"\bbonus\b", re.I)


def _says_bonus(lines, n):
    """The row, or the wrapped rest of its label (a line without figures), names the bonus issue."""
    below = lines[n + 1] if n + 1 < len(lines) else ""
    return bool(_SAYS_BONUS.search(lines[n] + " " + ("" if re.search(r"\d\.\d", below) else below)))


def _rows(page_texts):
    """Every readable data row: (metric, period, value, basis, page, line number, quote)."""
    return (row for row in _all_rows(page_texts) if row[1] is not PART_PERIOD)


def _all_rows(page_texts):
    issuer = _issuer_key(page_texts)
    tails = page_tails(page_texts)
    sums = list(_borrowing_sums(page_texts, issuer))
    yield from _capitalisation_totals(page_texts, sums)
    yield from sums
    yield from _confirmed_totals(page_texts, issuer, sums)
    for page, text in page_texts:
        if not text or not re.search(r"20\d{2}", text) or _UNRESTATED_SOURCE.search(text):
            continue
        after_bonus = bool(_NAV_AFTER_BONUS.search(text))
        lines = _join_wrapped(text.split("\n"))
        basis = financial_ratios.statement_basis(text)
        unit = detect_unit_detail(text)[0]
        own_statement = bool(_OWN_STATEMENT.search(text)) and not _NOT_OWN_STATEMENT.search(text)
        cash_statement = bool(_CASH_STATEMENT.search(text)) and not _NOT_OWN_STATEMENT.search(text)
        before = tails.get(page - 1, ())
        subsidiary = _subsidiary_page(text)
        for key, period, value, n in _down_rows(lines, issuer):
            if not _pro_forma(lines, n, before):
                yield key, period, value, basis, page, n, lines[n].strip(), False, False
        if own_statement and unit in UNIT_CRORE:
            for n, values in _balance_totals(lines):
                columns = _header_columns(lines, n, len(values), _STATEMENT_LINES, issuer)
                for period, value in zip(columns or (), values):
                    if value is not None:
                        if not _pro_forma(lines, n, before):
                            yield "totalAssets", period, value * UNIT_CRORE[unit], basis, page, n, lines[n].strip(), True, False
        for n, line in enumerate(lines):
            for key, rx, money in _LABELS:
                if key == "totalBorrowing" and subsidiary:
                    continue
                m = rx.match(line)
                if (not m or (key == "nav" and (_PRE_BONUS.search(line) or (
                        after_bonus and not _says_bonus(lines, n))))
                        or (money and (not (own_statement or (key == "opCashFlow" and cash_statement))
                                       or _narrowed(line[m.end():])))):
                    continue
                if _pro_forma(lines, n, before):
                    continue
                # The statutory (Schedule III) ratio table may define ROE, ROCE and debt to equity differently
                # from the KPIs the issue discloses, so its row can confirm a KPI row but never decides.
                statutory = not money and statutory_row(" ".join(lines[max(0, n - 10):n + 11]), text)
                if not money and _wrong_unit(key, line):
                    continue
                rest = line[m.end():].lstrip("”\"'’)")
                values = _values(rest, money)
                if values is None or (money and unit not in UNIT_CRORE):
                    continue
                columns = _header_columns(lines, n, len(values), _STATEMENT_LINES if money else _HEADER_LINES, issuer)
                if columns is None:
                    continue
                for period, value in zip(columns, values):
                    if value is None or (key == "opCashFlow" and _unsigned_outflow(m.group(0), values)):
                        continue
                    if money:
                        value = value * UNIT_CRORE[unit]
                    yield key, period, value, basis, page, n, line.strip(), money, statutory


def _same(a, b, money):
    if money:
        return abs(a - b) <= max(abs(a), abs(b)) * MONEY_TOLERANCE + 0.006
    return abs(a - b) <= RATIO_TOLERANCE


def _places(group):
    """How many printed places state a figure. Two readers of one page (position reads carry a
    ("pos", row) line number) see the same rows, so a page counts what one reader saw, never the sum."""
    pages = {}
    for r in group:
        pages.setdefault(r[2], ([], []))[isinstance(r[3], tuple)].append(r[3])
    return sum(max(len(set(text)), len(set(pos))) for text, pos in pages.values())


def read_period_figures(page_texts, reads=None):
    """{(period, basis): {metric: {value, page, quote, secondPage}}}, plus the refused cells.

    Money is in crore. `basis` is "consolidated", "standalone" or None; a row that states no basis
    counts for the stated one, so it can prove it but never makes a second set of its own.
    """
    seen = {}
    reads = list(_rows(page_texts) if reads is None else reads)
    borrowings = [r for r in reads if r[0] == "totalBorrowing"]
    for key, period, value, basis, page, n, quote, money, statutory in reads:
        if key != "totalBorrowing":
            seen.setdefault((key, period), []).append((value, basis, page, n, quote, money, statutory))
    stated = {b for reads in seen.values() for _v, b, *_r in reads if b}
    figures, refused = {}, []
    for (key, period), reads in seen.items():
        # A confirm-only read never says which set of accounts a figure belongs to.
        bases = sorted(stated & {r[1] for r in reads if not r[6]}) or [None]
        for basis in bases:
            group = [r for r in reads if r[1] in (basis, None)]
            own = [r for r in group if not r[6]]
            if not own:
                continue
            first = own[0]
            group = own + [r for r in group if r[6] and _same(first[0], r[0], r[5])]
            if any(not _same(first[0], r[0], r[5]) for r in own[1:]):
                refused.append((key, period, basis, "printed_values_differ"))
                continue
            if _places(group) < 2:
                refused.append((key, period, basis, "printed_once"))
                continue
            figures.setdefault((period, basis), {})[key] = {
                "value": round(first[0], 2), "page": first[2], "quote": first[4],
                "secondPage": next((r[2] for r in group if r[2] != first[2]), first[2]),
            }
    for (period, basis), cell in _note_ratios(page_texts).items():
        # Another row printing a different figure for the year keeps it blank: neither is picked.
        if any(not _same(cell["value"], r[0], False) for r in seen.get(("debtToEquity", period), ())
               if not r[6] and (basis is None or r[1] in (basis, None))):
            continue
        sets = [b for p, b in figures
                if p == period and b is not None and set(figures[(p, b)]) - {"opCashFlow"}]
        target = basis if basis is not None or not sets else sets[0]
        figures.setdefault((period, target), {}).setdefault("debtToEquity", cell)
        refused = [r for r in refused if r[:2] != ("debtToEquity", period)]
    totals, unproven = _borrowing_figures(borrowings)
    for period_basis, cell in totals.items():
        figures.setdefault(period_basis, {})["totalBorrowing"] = cell
    return figures, refused + unproven


# A figure that cannot be true beside the balance sheet total is dropped with the total.
_BELOW_ASSETS = ("totalLiabilities", "totalBorrowing", "reserves")


# Same ranges the shared financial checks allow; a return on negative net worth means nothing.
_RATIO_BOUNDS = {"roe": (-100, 300), "ronw": (-100, 300), "roce": (-100, 300), "debtToEquity": (0, 1000)}
_PRE_BONUS = re.compile(r"(?:pre|before|prior\s+to(?:\s+the)?)[\s-]*bonus", re.I)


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


# Proof only (OD-357): the average the document divides its return by. Never shown, never stored as net worth.
_AVERAGE_NET_WORTH = re.compile(_MARKER + r"average\s+(?:restated\s+)?net\s*-?\s*worth\b", re.I)
_AVERAGE_EQUITY = re.compile(_MARKER + r"average\s+(?:restated\s+)?(?:total\s+)?equity\b(?!\s*share)", re.I)
_RETURN_ON_NET_WORTH = re.compile(RATIO_LABELS["ronw"], re.I)


def average_net_worth(page_texts, words_by_page):
    """The proof rows, or none: a failure here is logged with its cause and costs only this proof.
    Running out of memory still stops the run."""
    try:
        return _average_net_worth(page_texts, words_by_page)
    except MemoryError:
        raise
    except Exception as exc:  # noqa: BLE001 - no other figure of the document may be lost to it
        sys.stderr.write("average net worth reader failed (%s: %s)\n" % (type(exc).__name__, exc))
        return []


def _average_net_worth(page_texts, words_by_page):
    """Printed average net worth per full fiscal year, in crore. Consolidated wins; two values that
    differ for one year drop that year."""
    import kpi_table_layout as layout  # it imports this module

    def labels_for(text):
        if not text or not re.search(r"average", text, re.I) or _UNRESTATED_SOURCE.search(text) \
                or _subsidiary_page(text) or detect_unit_detail(text)[0] not in UNIT_CRORE:
            return None
        return [_AVERAGE_NET_WORTH] + ([_AVERAGE_EQUITY] if _RETURN_ON_NET_WORTH.search(text) else [])

    texts = dict(page_texts)
    reads = [(year, value * UNIT_CRORE[detect_unit_detail(texts[page])[0]],
              financial_ratios.statement_basis(texts[page]), page, quote)
             for year, value, page, quote in layout.average_reads(
                 page_texts, words_by_page, labels_for, _issuer_key(page_texts))]
    if any(r[2] == "consolidated" for r in reads):
        reads = [r for r in reads if r[2] != "standalone"]
    out = []
    for year in sorted({r[0] for r in reads}, reverse=True):
        here = [r for r in reads if r[0] == year]
        if all(_same(here[0][1], r[1], True) for r in here):
            basis = next((r[2] for r in here if r[2]), None)
            out.append({"fiscalYear": year, "value": round(here[0][1], 4),
                        "isConsolidated": None if basis is None else basis == "consolidated",
                        "page": here[0][3], "quote": here[0][4]})
    return out


def period_rows(page_texts, reads=None):
    """The stored shape: one row per period, newest first. Consolidated wins over standalone."""
    figures, refused = read_period_figures(page_texts, reads)
    by_period = {}
    for (period, basis), cells in figures.items():
        by_period.setdefault(period, {})[basis] = cells
    # Rows that state no basis belong to the same set as the stated one; consolidated wins.
    for period, sets in by_period.items():
        stated = [b for b in ("consolidated", "standalone") if b in sets]
        # The cash flow never decides which set the other figures come from.
        decides = [b for b in stated if set(sets[b]) - {"opCashFlow"}]
        if not decides and not set(sets.get(None, {})) - {"opCashFlow"}:
            decides = stated
        basis = decides[0] if decides else None
        cells = {**sets.get(None, {}), **sets.get(basis, {})}
        if basis is None and stated and "opCashFlow" in sets[stated[0]]:
            cells.setdefault("opCashFlow", sets[stated[0]]["opCashFlow"])
        by_period[period] = (basis, cells)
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

"""Period figures read from word positions, a second reader beside kpi_table's line-text one.

Input is one word list per page, `(x0, x1, top, bottom, text)`, from the PDF's text layer. A scanned
page gets none: its OCR text passes number guards that raw OCR words would skip. Rows are rebuilt from
the y positions, a label wrapped inside its cell is joined, and each value column takes its period
from the header text above it. The labels, the refusals and the two-place rule are kpi_table's own.

A position read is pooled with the line-text read of the same page: readings that differ are refused,
and one page never counts the same printed row twice.
"""
import collections
import re
import sys

import financial_ratios
import kpi_table as K

_YEAR = re.compile(r"(?<![\d,.])20\d{2}(?![\d,]|\.\d)")
_DATEISH = re.compile(
    r"(?<![\d,.])20\d{2}(?![\d,]|\.\d)|\b(?:January|February|March|April|May|June|July|August|September|October|"
    r"November|December)\b|\b(?:fiscal|FY)\b|^2 ?0 ?[23] ?[0-9]$", re.I)  # last: a spaced year alone
_VALUEISH = re.compile(r"^(?:\(?-?\d[\d,]*(?:\.\d+)?\)?%?\)?[*^#]*x?|NA|N\.A\.?|Nil|-|–|—|%)$", re.I)
_FISCAL = re.compile(r"(?:\b(?:fiscal|FY|financial\s+year)\b[\s.'’-]*)(20\d{2})(?![-\d])|\bFY[\s'’-]*(\d{2})(?![-\d])", re.I)


# A heading that says which columns are full years, each ending on March 31.
_FULL_YEARS = re.compile(
    r"(?:years?|fiscals?)\s+ended\s+(?:on\s+)?(?:March\s*31|31\s*(?:st\s+)?March)|\bfiscals?\b"
    r"|\bas\s+(?:at|on|of)\s+(?:31(?:st)?\s*)?March\b", re.I)


# The heading words of the label, serial and note columns, however many share a line.
_LABEL_HEAD = re.compile(r"^\s*(?:(?:particulars|metrics?|kpis?|ratios?|units?|notes?|annexure|s[rl]\.?|no\.?)\s*)+$", re.I)


# The issuer's own earlier name is not another company.
_FORMER_NAME = re.compile(r"\s*\(?\s*formerly\s+known\s+as\b", re.I)


# "Three months period ended 2024": the comparative quarter, its month written once over both.
_COMPARED_PERIOD = re.compile(r"\b(?:months?|period|quarter)\s+ended\b|\bmonths?\s+period\b", re.I)


# Any sign of a quarter or half year: a month other than March in full, short ("Sept.") or numbers.
_PART_YEAR = re.compile(
    r"\b(?:Jan(?:uary)?|Feb(?:ruary)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|"
    r"Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?![a-z])"
    r"|\b\d{1,2}[./-](?:0?[124-9]|1[0-2])[./-](?:20)?\d{2}\b"
    r"|\bmonths?\b|\bquarter\b|\bhalf[\s-]*year|\b(?:H[12]|Q[1-4]|9M|6M|3M)\b", re.I)


# Words that make the figures after a ratio's name something other than the ratio.
_NOT_THE_RATIO = re.compile(r"change|increase|decrease|varian|growth|margin|weight", re.I)


# A "Note No." / "Annexure" column holds references, not figures.
_NOTE_HEAD = re.compile(r"^(?:note|notes|note\s*no\.?|notes?\s+no\.?|annexure)$", re.I)
# A risk factor's insurance-cover table prints "Total assets" of its own.
_NOT_STATEMENT_TABLE = re.compile(r"insurance\s+coverage", re.I)
_PERIOD_LABEL = re.compile(
    r"^\s*(?:\(?[a-z0-9]{1,3}[).]\s*)?(?:as\s+(?:on|at|of)\b|for\s+the\b|fiscals?\b|financial\s+year\b|f\.?y\.?|year\b|"
    r"period\b|(?:three|six|nine)[\s-]+months?\b|(?:January|February|March|May|June|July|August|September|October|"
    r"November|December)\b|\d{1,2}(?:st|nd|rd|th)?\s+(?:March|June|September|December)\b|20\d{2}-\d{2}\b)", re.I)


# A down table's row that is a year alone, dated by a heading that says each year ends on March 31.
_BARE_YEAR_LABEL = re.compile(r"^\s*(20\d{2})[*^#]*\s*$")
_MARCH_TABLE = re.compile(
    r"(?:year\s+ended\s+(?:on\s+)?(?:March\s*31|31\s*(?:st\s+)?March)|^\s*fiscal(?:\s*/\s*period\s+ended)?\b)"
    r"(?=.*\b(?:weight|ro|return|nav|net\s+asset))", re.I)


# "31st March, '26": a two-digit year behind an apostrophe.
_SHORT_YEAR = re.compile(r"(?<![A-Za-z0-9])['’‘](1[89]|2\d|3[0-5])(?![\dA-Za-z])")


_DATE_PART = re.compile(r"^(?:20\d{2}[*^#]*|\d{1,2},)$")


# Words inside a label that do not change what it names.
_LABEL_NOISE = re.compile(
    r"\bof\s+(?:face\s+value\s+)?(?:₹|rs\.?|inr)\s*\d+\s*(?:/-)?\s*(?:each)?"
    r"|\bafter\s+(?:the\s+)?bonus(?:\s+issue)?\b"
    r"|(?<=[a-z][a-z])\d(?:\s*&\s*\d)?(?=[\s(%]|$)", re.I)


# Label forms that name a measure the label list already knows: a quoted abbreviation, a note
# reference, a leading item letter, a cell whose "share" wrapped below the figures.
_LABEL_FORMS = [(re.compile(p, re.I), r) for p, r in (
    (r"\(\s*[“”\"'‘’]\s*NAV\s*[“”\"'‘’]\s*\)", "(NAV)"),
    (r"^\s*NAV\s*\(\s*(?:in\s+)?(?:₹|rs\.?|inr)\s*\)", "NAV per share"),
    (r"(net\s+asset\s+value(?:\s*\(nav\))?\s+per)(?:\s+equity)?(?=\s+\(?-?\d[\d,]*\.\d+\)?(?:\s+\(?-?\d|\s*$))",
     r"\1 share"),
    (r"\bnet-worth\b", "Net worth"),
    (r"^\s*(?:total\s+|[a-z]\s+)(?=(?:other\s+equity|reserves)\b)", ""),
    (r"\b(other\s+equity|surplus)\s+(?:(?-i:[IVXL]{2,5})|\d{1,2}(?-i:[A-Z]))(?=\s+\(?\d)", r"\1"),
)]


def tidy_label(line):
    """A row with the noise in its label taken out; the figures are untouched."""
    line = re.sub(r"^\s*\(\s*[ivx]{1,4}(?=\s)|^\s*[A-Z]\s+(?=(?:Net|Return|Total|Debt|Reserves)\b)", "", line)
    line = re.sub(r"\bassets\s+value\b", "Asset Value", line, flags=re.I)
    line = _NAV_ALIAS.sub("NAV per share", line)
    for form, plain in _LABEL_FORMS:
        line = form.sub(plain, line)
    line = _LABEL_NOISE.sub(" ", line)
    # A one-letter formula reference between the label and its first figure: "Reserves & Surplus A 3,140.84".
    return re.sub(r"(?<=[a-z)])\s+[A-Z](?=\s+\(?-?\d)", "", " ".join(line.split()))


# A glyph pdfplumber cannot map, most often the space of a subset font: "1.63(cid:3)".
_UNMAPPED = re.compile(r"\(cid:\d+\)")


def clean_page(page):
    page = dict(page, words=[w[:4] + (_SHORT_YEAR.sub(r"20\1", w[4]),) for w in page["words"]],
                text=_SHORT_YEAR.sub(r"20\1", page["text"]))
    if "(cid:" not in page["text"]:
        return page
    words = []
    for x0, x1, top, bottom, text in page["words"]:
        step = (x1 - x0) / max(1, len(_UNMAPPED.sub(" ", text)))
        for m in re.finditer(r"\S+", _UNMAPPED.sub(" ", text)):
            words.append((x0 + step * m.start(), x0 + step * m.end(), top, bottom, m.group()))
    return dict(page, text=_UNMAPPED.sub(" ", page["text"]), words=words)


# "NAV / Book Value per share" names the same measure as "NAV per share".
_NAV_ALIAS = re.compile(r"\b(?:nav|net\s+asset\s+value)\s*/\s*book\s+value\b(?:[^\d\[]*?per\s+share)?", re.I)


class Row:
    def __init__(self, words):
        self.words = sorted(words)
        self.top = min(w[2] for w in words)
        self.bottom = max(w[3] for w in words)
        self.text = " ".join(w[4] for w in self.words)


# Pages that can hold a figure this module reads; word positions are kept for no other page.
_WORTH_READING = re.compile(
    r"return\s+on|\bro(?:e|ce|nw)\b|debt|net\s+assets?\s+value|\bnav\b|net\s*worth|total\b|reserves|other\s+equity", re.I)


def page_words(page, text):
    """The words of one open pdfplumber page, or [] where nothing this module reads can be."""
    if not (_YEAR.search(text) or _SHORT_YEAR.search(text)) or not _WORTH_READING.search(text):
        return []
    return [(w["x0"], w["x1"], w["top"], w["bottom"], w["text"]) for w in page.extract_words()]


def figures(page_texts, words_by_page):
    """period_rows for the extractor. A failure of the position reader is logged with its cause and
    the line-text reader's answer stands; running out of memory still stops the run."""
    pages = [{"i": i, "text": t, "words": words_by_page.get(i, [])} for i, t in page_texts]
    try:
        return period_rows(pages)
    except MemoryError:
        raise
    except Exception as exc:  # noqa: BLE001 - the current reader must not be lost to the second one
        sys.stderr.write("position table reader failed (%s: %s); line-text reader only\n" % (type(exc).__name__, exc))
        return K.period_rows(page_texts)


# "As of and for the Financial Year" over bare years: March year ends. Used by the average net worth proof only.
_FINANCIAL_YEARS = re.compile(_FULL_YEARS.pattern + r"|\bfinancial\s+year\b", re.I)


def average_reads(page_texts, words_by_page, labels_for, issuer):
    """(fiscal year, printed value, basis, page, line, unit) for each full-year cell of an average net worth row."""
    for i, text in page_texts:
        labels = labels_for(text)
        if not labels or not words_by_page.get(i):
            continue
        rows = build_rows(clean_page({"i": i, "text": text, "words": words_by_page[i]})["words"])
        plain = [r.text for r in rows]
        for n, row in enumerate(rows):
            label = _label_of(rows, n)
            m = label and next((m for m in (rx.match(label) for rx in labels) if m), None)
            if not m or K._pro_forma(plain, n, K.page_tails(page_texts).get(i - 1, ())):
                continue
            cells = split_row(row)[1]
            columns = value_columns(cells, True)
            values = K._values(" ".join(w[4] for w in cells), True)
            if not columns or not values or len(columns) != len(values):
                continue
            dates = header_columns(rows, n, columns, K._STATEMENT_LINES, issuer, _FINANCIAL_YEARS)
            for period, value in zip(dates or (), values):
                if period is not K.PART_PERIOD and value is not None and value > 0 and period[1] == 3:
                    yield period[0], value, i, row.text


def build_rows(words):
    """Words whose vertical centres lie within half a word height are one printed row."""
    if not words:
        return []
    height = sorted(w[3] - w[2] for w in words)[len(words) // 2] or 1.0
    groups = []
    for w in sorted(words, key=lambda w: (w[2] + w[3]) / 2):
        centre = (w[2] + w[3]) / 2
        if groups and centre - groups[-1][0] <= height * 0.5:
            groups[-1][1].append(w)
        else:
            groups.append([centre, [w]])
    return [Row(g) for _c, g in groups]



def split_row(row):
    """(label words, value words): the values are the trailing run of figure-like words."""
    at = len(row.words)
    # A year or a day ("31,") belongs to a printed date in the label, not to the figures.
    while at and _VALUEISH.match(row.words[at - 1][4]) and not _DATE_PART.match(row.words[at - 1][4]):
        at -= 1
    return row.words[:at], row.words[at:]


def value_columns(values, money):
    """The x extent of each printed cell, matching kpi_table._values' count; None when unclear."""
    pattern = K._MONEY_VALUE if money else K._RATIO_VALUE
    cells = [w for w in values if pattern.match(w[4].rstrip("x")) or K._BLANK.match(w[4])]
    start = next((i for i, w in enumerate(cells) if pattern.match(w[4].rstrip("x")) or K._BLANK.match(w[4])), None)
    return None if start is None else [(w[0], w[1]) for w in cells[start:]]


# Some PDFs space the letters of a heading apart: "Marc h 3 1 , 2 026".
_SPACED_MONTH = re.compile(r"\b(?:%s)\b" % "|".join(" ?".join(m) for m in (
    "January", "February", "March", "April", "June", "July", "August", "September", "October",
    "November", "December")), re.I)


_WHOLE_MONTH = re.compile(_SPACED_MONTH.pattern.replace(" ?", ""), re.I)


def _mend(text):
    mended = _SPACED_MONTH.sub(lambda m: m.group(0).replace(" ", ""), text)
    # Digits are rejoined only beside a whole month: a year rejoined beside a split "Ja n" or
    # "m onths" would read as a bare year, and so as a March year end.
    if not _WHOLE_MONTH.search(mended):
        return mended
    mended = re.sub(r"(?<=[a-z] )([123]) ([0-9])(?=\s*,)", r"\1\2", mended)
    return re.sub(r"\b2 ?0 ?([23]) ?([0-9])\b", r"20\1\2", mended)


# A day or a lone letter beside a year is a month or period word the PDF split ("De c 31,", "m onths").
_UNREAD_DATE = re.compile(r"(?<![\w,.])(?:[12]?\d|3[01])(?:st|nd|rd|th)?\s*,|(?<![\w(])[A-Za-z](?![\w)])|\d ?/ ?\d")


def _phrases(row):
    """Words closer than a space and a half are one header phrase."""
    out = []
    for word in row.words:
        x0, x1, top, bottom, text = word
        if out and x0 - out[-1][1] <= (bottom - top) * 0.7:
            out[-1][1] = x1
            out[-1][2] += " " + text
            out[-1][3].append(word)
        else:
            out.append([x0, x1, text, [word]])
    for phrase in out:
        phrase[2] = _mend(phrase[2])
    return out


def _one_date_each(phrase):
    """Headings set close together read as one phrase; cut it after each year it prints."""
    x0, x1, text, words = phrase
    if len(_YEAR.findall(text)) < 2:
        return [(x0, x1, text)]
    out, chunk = [], []
    for word in words:
        chunk.append(word)
        if _YEAR.search(word[4]):
            out.append((word[0], word[1], " ".join(w[4] for w in chunk)))
            chunk = []
    return out


def _zones(columns):
    centres = [(a + b) / 2 for a, b in columns]
    if len(centres) < 2 or centres != sorted(centres):
        return None, None
    gaps = [b - a for a, b in zip(centres, centres[1:])]
    edges = [centres[0] - gaps[0] / 2]
    edges += [(a + b) / 2 for a, b in zip(centres, centres[1:])]
    edges.append(centres[-1] + gaps[-1] / 2)
    return centres, edges


# "Half year ended 2025-26" with no month anywhere in its cell is a part year, not a March year end.
_PART_WORDS = re.compile(r"\bhalf[\s-]*year|\b(?:three|six|nine)[\s-]*months?\b|\bquarter\b", re.I)


def _cell_date(text):
    if re.search(r"\b(?:H[12]|Q[1-4]|9M|6M|3M)\b", text):  # "H1 FY27" is a half year, not FY27
        return None
    if _PART_WORDS.search(text) and not K._MONTH_MARK.search(text):
        return None
    dates = {d for d, _l in financial_ratios.period_tokens(text)}
    for full, short in _FISCAL.findall(text):
        dates.add((int(full) if full else 2000 + int(short), 3, 31))
    if len(dates) > 1:
        # "Fiscal 2025" beside "March 31, 2025" is one date; anything else is two.
        return None
    if dates:
        return dates.pop()
    years = set(_YEAR.findall(text))
    months = list(K._MONTH_MARK.finditer(text))
    if len(years) != 1:
        return None
    year = int(years.pop())
    if months:
        names = {m.group("month")[:3].lower() for m in months}
        days = {int(d) for m in months for d in (m.group("d"), m.group("d2")) if d}
        if len(names) != 1:
            return None
        month = K._MONTH_NUMBER[names.pop()]
        day = K._MONTH_LAST[month]
        if days - {day, 29 if month == 2 else day}:
            return None
        return (year, month, day)
    if re.search(r"\bfiscals?\b|\bfinancial\s+year\b|\bFY\b|March\s*31|31\s*(?:st\s+)?March", text, re.I):
        return (year, 3, 31)
    return None


def _is_data(row, edges):
    """A row of figures under the columns, so not part of the heading."""
    inside = [w for w in row.words if edges[0] <= (w[0] + w[1]) / 2 <= edges[-1]]
    figures = [w for w in inside if re.match(r"^\(?-?(?:\d{1,3}(?:,\d{2,3})+|\d+\.\d+)\)?%?[*^#x]*$", w[4])]
    return len(figures) >= 2


def _year_over_first(phrase, edges):
    x0, x1, text = phrase[:3]
    return x0 < edges[0] <= x1 and bool(_YEAR.fullmatch(text.strip(" *^#"))
                                         or (len(text) < 30 and K._MONTH_MARK.search(text) and _YEAR.search(text)))


def header_columns(rows, row_at, columns, reach, issuer, full_years=_FULL_YEARS):
    """One period per value column, from the header cells above it, or None."""
    centres, edges = _zones(columns)
    if centres is None:
        return None
    height = max(1.0, rows[row_at].bottom - rows[row_at].top)

    def dated(row):
        return any(edges[0] <= (p[0] + p[1]) / 2 <= edges[-1] and _DATEISH.search(p[2])
                   or _year_over_first(p, edges) for p in _phrases(row))

    low = max(0, row_at - reach)
    anchor = next((i for i in range(row_at - 1, low - 1, -1)
                   if not _is_data(rows[i], edges) and dated(rows[i])), None)
    if anchor is None:
        return None
    band = [anchor]
    for step in (-1, 1):
        i = anchor + step
        while low <= i < row_at:
            gap = rows[band[0]].top - rows[i].bottom if step < 0 else rows[i].top - rows[band[-1]].bottom
            if gap > height * 1.6 or _is_data(rows[i], edges):
                break
            # The label column's own heading ("Particulars Units") does not end the column headings.
            beside = bool(_LABEL_HEAD.match(rows[i].text)) and all(w[1] < edges[0] for w in rows[i].words)
            if not beside and not dated(rows[i]) \
                    and not re.search(r"ended|as\s+(?:at|on|of)|\b(?:three|six|nine)\s+months\b", rows[i].text, re.I):
                break
            band = [i] + band if step < 0 else band + [i]
            i += step
    for i in range(band[0], row_at):
        if K._other_company(rows[i].text, issuer) and not financial_ratios.period_tokens(rows[i].text):
            return None
    first = max(0, band[0] - 6)
    over = [rows[i].text for i in range(first, band[-1] + 1)
            if not (issuer and _FORMER_NAME.match(rows[i].text)
                    and any(issuer in K._name_key(r.text) for r in rows[max(0, i - 2):i]))]
    if K._names_a_company(over, issuer):
        return None
    cells = [[] for _ in centres]
    marked = set()  # columns a part-year mark stands in, from heading rows only
    # "For the financial year ended March 31," over bare years: every column is a March year end.
    whole = " ".join(rows[i].text for i in band)
    months = {m.group("month")[:3].lower() for m in K._MONTH_MARK.finditer(whole)}
    march = months <= {"mar"} and bool(re.search(r"March\s*31|\bfiscals?\b|\bfinancial\s+year\b", whole, re.I))
    for i in band:
        for x0, x1, text in (part for p in _phrases(rows[i])
                             for part in ([p[:3]] if p[0] < edges[0] and len(p[2]) > 60 else _one_date_each(p))):
            # A sentence running in from the label column is prose above the table, not a column head.
            if x0 < edges[0] and len(text) > 60:
                continue
            under = [n for n, c in enumerate(centres) if x0 <= c <= x1]
            if len(under) < 2:
                mid = (x0 + x1) / 2
                # A heading set left of a narrow cell ("NA") still belongs to the one column it covers.
                under = [n for n in range(len(centres)) if edges[n] <= mid < edges[n + 1]] or under
            # A year set left of the first figure still overlaps its column.
            if not under and _year_over_first((x0, x1, text), edges):
                under = [0]
            for n in under:
                cells[n].append(text)
                if K._heads_columns(rows[i].text, len(centres)) and K._UNNAMED_PART.search(text):
                    marked.add(n)
    dates = [_cell_date(_mend(" ".join(c))) for c in cells]  # a month can break over two lines
    # "HY 2025-26" is left out of its table: its column holds no full year, and the others still read.
    part_marked = {n for n in marked if not K._MONTH_MARK.search(" ".join(cells[n]))}
    # A mark on a heading row that stands over no column: which year is the part year is unknown.
    if not part_marked and K._mark_heads_table([r.text for r in rows[max(0, band[0] - 2):band[0]]],
                                                [r.text for r in rows[band[0]:row_at]], len(centres)):
        return None
    for n in part_marked:
        dates[n] = None
    _date_the_comparative(dates, cells)
    # Beside a June or September column, a year alone is the full year the heading names.
    if march or full_years.search(whole):
        bare = {}
        for n, c in enumerate(cells):
            years = set(_YEAR.findall(" ".join(c)))
            if dates[n] is None and n not in part_marked and len(years) == 1 \
                    and not (K._MONTH_MARK.search(" ".join(c)) or _PART_YEAR.search(" ".join(c))
                             or _UNREAD_DATE.search(" ".join(c))):
                bare[n] = int(years.pop())
        anchored = _past_the_latest_quarter(dates, bare)
        for n, year in bare.items():
            if n in anchored or _nearer_a_full_year([rows[i] for i in band], centres[n], full_years):
                dates[n] = (year, 3, 31)
    # A table whose heading had to be rejoined is trusted only where every column names its month:
    # otherwise "9M FY 2026", read as a fiscal year, would pass once its neighbours became readable.
    texts = [rows[i].text for i in band] + [" ".join(c) for c in cells]
    if any(_mend(t) != t for t in texts) and not all(K._MONTH_MARK.search(_mend(" ".join(c))) for c in cells):
        return None
    if any(d is None for n, d in enumerate(dates) if n not in part_marked):
        return None
    full = [d for n, d in enumerate(dates) if n not in part_marked]
    if not full or not _in_column_order(full):
        return None
    return [K.PART_PERIOD if n in part_marked else d for n, d in enumerate(dates)]


def _date_the_comparative(dates, cells):
    """A year-before part-year column takes the one month the other part-year columns name."""
    part = [d for d in dates if d and d[1] != 3]
    ends = {d[1:] for d in part}
    if len(ends) != 1:
        return
    before = max(d[0] for d in part) - 1
    for n, c in enumerate(cells):
        text = " ".join(c)
        if dates[n] is None and _COMPARED_PERIOD.search(text) and not K._MONTH_MARK.search(text) \
                and _YEAR.findall(text) == [str(before)]:
            dates[n] = (before, *ends.pop())
            return


def _past_the_latest_quarter(dates, bare):
    """Bare-year columns that cannot be quarters: a run starting beside the latest part-year column
    with that column's own year. A comparative quarter is always an earlier year."""
    part = [(d[0], n) for n, d in enumerate(dates) if d and d[1] != 3]
    if not part:
        return set()
    year, at = max(part)
    found = set()
    for step in (-1, 1):
        n = at + step
        if bare.get(n) != year:
            continue
        while n in bare:
            found.add(n)
            n += step
    return found


def _nearer_a_full_year(band, centre, full_years=_FULL_YEARS):
    """A heading over two quarter columns is often narrower than both, so a bare year is a March year
    end only where a March or Fiscal heading stands nearer to it than any quarter or half-year one.
    "Fiscal" set over a December or June heading names that year end, not March."""
    phrases = [p[:3] for row in band for p in _phrases(row)]
    part = [(a, b) for a, b, text in phrases if _PART_YEAR.search(text)]
    full = [(a, b) for a, b, text in phrases
            if re.search(r"\bMarch\b", text, re.I)
            or (full_years.search(text) and not any(a <= d and c <= b for c, d in part))]

    def gap(spans):
        return min((max(a - centre, centre - b, 0) for a, b in spans), default=float("inf"))

    return gap(full) < gap(part)


def _in_column_order(dates):
    """Columns run one way in date order, or the part-year columns stand as one group at an end
    ("June 2025, June 2024, March 2025, March 2024"). The full year beside that group must be the
    latest one: an earlier year there may be last year's quarter taken for a March year end."""
    if len(set(dates)) != len(dates):
        return False
    part = [d[1] != 3 for d in dates]
    switches = [n for n in range(1, len(part)) if part[n] != part[n - 1]]
    if len(switches) > 1:
        return False
    if switches:
        at = switches[0]
        beside = dates[at] if part[at - 1] else dates[at - 1]
        if beside != max(d for d, p in zip(dates, part) if not p):
            return False
    groups = [[d for d, p in zip(dates, part) if p == flag] for flag in (True, False)]
    return any(all(sign(a, b) for group in groups for a, b in zip(group, group[1:]))
               for sign in (lambda a, b: a > b, lambda a, b: a < b))


def _label_of(rows, at):
    """The row's label, with the lines wrapped above and below it inside the label cell."""
    label, values = split_row(rows[at])
    if not values:
        return None
    edge = values[0][0]
    height = max(1.0, rows[at].bottom - rows[at].top)

    def part(i, near):
        row = rows[i]
        gap = max(row.top - near.bottom, near.top - row.bottom)
        if gap > height * 0.9 or row.words[-1][1] >= edge or split_row(row)[1]:
            return None
        return row

    def named(text):
        return any(rx.match(text) for _k, rx, _m in K._LABELS)

    parts = [" ".join(w[4] for w in label)] if label else []
    left = label[0][0] if label else None
    near = rows[at]
    for i in range(at - 1, max(-1, at - 3), -1):
        row = part(i, near)
        # A wrapped label starts at the label's own left edge; a section heading stands apart.
        if row is None or (left is not None and abs(row.words[0][0] - left) > height * 2.5):
            break
        if label and not re.search(r"^[a-z(]", parts[0]):
            break
        parts.insert(0, row.text)
        near = row
    near = rows[at]
    for i in range(at + 1, min(len(rows), at + 3)):
        row = part(i, near)
        whole = " ".join(parts)
        if row is None or (label and not re.match(r"[a-z(%]", row.text)
                           and (named(whole) or not named(whole + " " + row.text))):
            break
        parts.append(row.text)
        near = row
    return " ".join(parts)


def _figure_lines(rows):
    """Each printed row as one line: its joined label, then its cells."""
    out = []
    for i, row in enumerate(rows):
        label = _label_of(rows, i)
        if label is None:
            out.append((row.text, row.text))
        else:
            out.append(((label + " " + " ".join(w[4] for w in split_row(row)[1])).strip(), row.text))
    return out


def drop_notes(rows, at, reach):
    """The row without the reference printed in a Note or Annexure column."""
    for i in range(at - 1, max(0, at - reach) - 1, -1):
        for x0, x1, text, _w in _phrases(rows[i]):
            if _NOTE_HEAD.match(text.strip()):
                pad = (x1 - x0) * 0.4 + 4
                kept = [w for w in rows[at].words
                        if not (x0 - pad <= (w[0] + w[1]) / 2 <= x1 + pad and len(w[4]) <= 6)]
                return Row(kept) if kept else rows[at]
    return rows[at]


def _under_march_heading(rows, at):
    """Only year rows stand between this one and the March heading. Any other line there may be the
    first half of this label ("Period ended September 30," / "2026*")."""
    for i in range(at - 1, max(-1, at - 5), -1):
        if _MARCH_TABLE.search(rows[i].text):
            return True
        label = _label_of(rows, i)
        if not (label and _BARE_YEAR_LABEL.match(label)):
            return False
    return False


def _lines_under(rows, at):
    """The lines below a row up to the next row with figures in its value columns: where its label
    may wrap to. A number inside the label ("Rs. 10") does not end it."""
    values = split_row(rows[at])[1]
    edge = values[0][0] - 8 if values else float("inf")
    for row in rows[at + 1:]:
        if any(w[0] >= edge for w in split_row(row)[1]):
            return
        yield row.text


def down_table_reads(rows, issuer):
    """(metric, period, value, row number) from tables whose rows are periods: the measure is the
    heading above the figure's own column, else the nearest heading of the table."""
    periods = {}
    for n, row in enumerate(rows):
        label = _label_of(rows, n)
        if label is None:
            continue
        values = split_row(row)[1]
        year = _BARE_YEAR_LABEL.match(label)
        wrapped = " ".join(_lines_under(rows, n)) if year else ""
        if year and _under_march_heading(rows, n) \
                and not (_PART_YEAR.search(wrapped) or K._MONTH_MARK.search(wrapped)):
            date = (int(year.group(1)), 3, 31)
        elif _PERIOD_LABEL.match(label):
            date = _cell_date(label)
        else:
            continue
        if date and values and K._RATIO_VALUE.match(values[0][4]) and len(values) <= 2:
            periods[n] = (date, values)
    for n, (date, values) in periods.items():
        x0, x1 = values[0][0], values[0][1]
        for j in range(n - 1, max(0, n - K._DOWN_REACH) - 1, -1):
            if j in periods:
                continue
            over = " ".join(t for a, b, t, _w in _phrases(rows[j]) if a <= x1 + 8 and b >= x0 - 8)
            heading = over if any(rx.search(over) for rx in K._DOWN_HEADING.values()) \
                or K._OTHER_MEASURE.search(over) else rows[j].text
            if K._OTHER_MEASURE.search(heading) or K._other_company(rows[j].text, issuer):
                break
            named = [k for k, rx in K._DOWN_HEADING.items() if rx.search(heading)]
            if named:
                span = " ".join(r.text for r in rows[j:n + 1])
                if len(named) == 1 and not K._wrong_unit(named[0], span) and not (
                        named[0] == "nav" and any(K._PRE_BONUS.search(r.text) for r in rows[max(0, j - 1):n + 1])):
                    value = K._values("%s %s" % (values[0][4], values[0][4]), False)
                    if value:
                        yield named[0], date, value[0], n
                break


def position_rows(pages):
    """The same tuples as kpi_table._rows, read from positions. `pages` = [{i, text, words}]."""
    pages = [clean_page(p) for p in pages]
    issuer = K._issuer_key([(p["i"], p["text"]) for p in pages])
    units = collections.Counter(u for u in (K.detect_unit_detail(p["text"])[0] for p in pages if p["text"])
                                if u in K.UNIT_CRORE)
    usual = units.most_common(1)[0][0] if units else None
    tails = K.page_tails([(p["i"], p["text"]) for p in pages])
    for page in pages:
        text = page["text"]
        if not text or not re.search(r"20\d{2}", text) or K._UNRESTATED_SOURCE.search(text):
            continue
        after_bonus = bool(K._NAV_AFTER_BONUS.search(text))
        rows = build_rows(page["words"])
        lines = _figure_lines(rows)
        plain = [r.text for r in rows]
        basis = financial_ratios.statement_basis(text)
        unit = K.detect_unit_detail(text)[0]
        # A page that states no unit is read in the document's usual one, and only to confirm.
        stated_unit = unit in K.UNIT_CRORE
        unit = unit if stated_unit else usual
        own_statement = bool(K._OWN_STATEMENT.search(text)) and not (
            K._NOT_OWN_STATEMENT.search(text) or _NOT_STATEMENT_TABLE.search(text))
        down = list(K._down_rows(plain, issuer)) + list(down_table_reads(rows, issuer))
        before = tails.get(page["i"] - 1, ())
        for key, period, value, n in dict.fromkeys(down):
            if not K._pro_forma(plain, n, before):
                yield key, period, value, basis, page["i"], ("pos", n), plain[n], False, False
        for n, (line, _raw) in enumerate(lines):
            if K._pro_forma(plain, n, before):
                continue
            clean = drop_notes(rows, n, K._STATEMENT_LINES)
            if clean is not rows[n]:
                patched = rows[:n] + [clean] + rows[n + 1:]
                label = _label_of(patched, n)
                line = clean.text if label is None else (label + " " + " ".join(w[4] for w in split_row(clean)[1]))
            else:
                patched = rows
            line = tidy_label(K._normalize_numbers(line))
            found = [(key, m, money) for key, rx, money in K._LABELS for m in [rx.match(line)] if m
                     and not (key == "totalBorrowing" and K._subsidiary_page(text))]
            for key, m, money in found:
                if key == "nav" and after_bonus and not K._SAYS_BONUS.search(
                        line + " " + " ".join(_lines_under(patched, n))):
                    continue
                # The rest of a wrapped label, below the figures, may say the NAV is the one before the bonus issue.
                if (key == "nav" and (K._PRE_BONUS.search(line)
                                      # Joined: the phrase itself can break over two lines, at a hyphen too.
                                      or K._PRE_BONUS.search(
                                          re.sub(r"-\s+", "-", " ".join(_lines_under(patched, n)))))) or (
                        money and (unit not in K.UNIT_CRORE or K._narrowed(line[m.end():]))):
                    continue
                # Money printed outside the issuer's own statements, like a statutory ratio row, may
                # confirm an equal figure but never decides one.
                statutory = (not money and K.statutory_row(" ".join(plain[max(0, n - 10):n + 11]), text)) \
                    or (money and not (own_statement and stated_unit))
                if not money and K._wrong_unit(key, line):
                    continue
                rest = line[m.end():].lstrip("”\"'’)")
                values = K._values(rest, money)
                if values is None and not money and not _NOT_THE_RATIO.search(rest):
                    # A unit word or a written-out formula between the name and the figures.
                    values = K._values(" ".join(w[4] for w in split_row(patched[n])[1]), money)
                if values is None:
                    continue
                columns = value_columns(split_row(patched[n])[1], money)
                if columns is None or len(columns) < len(values):
                    continue
                # A long workings table can stand between a ratio and its column heading.
                dates = header_columns(rows, n, columns[-len(values):], K._STATEMENT_LINES, issuer)
                if dates is None:
                    continue
                for period, value in zip(dates, values):
                    if period is not K.PART_PERIOD and value is not None and not (key == "opCashFlow" and K._unsigned_outflow(m.group(0), values)):
                        value = value * K.UNIT_CRORE[unit] if money else value
                        yield key, period, value, basis, page["i"], ("pos", n), plain[n], money, statutory
        if own_statement and unit in K.UNIT_CRORE:
            for n, values in K._balance_totals(plain):
                if K._pro_forma(plain, n, before):
                    continue
                columns = value_columns(split_row(rows[n])[1], True)
                if columns is None or len(columns) < len(values):
                    continue
                dates = header_columns(rows, n, columns[-len(values):], K._STATEMENT_LINES, issuer)
                for period, value in zip(dates or (), values):
                    if period is not K.PART_PERIOD and value is not None:
                        yield ("totalAssets", period, value * K.UNIT_CRORE[unit], basis, page["i"], ("pos", n),
                               plain[n], True, not stated_unit)


def period_rows(pages, text_reader=True):
    """kpi_table.period_rows over the position reads, pooled with the line-text reads."""
    pages = [clean_page(p) for p in pages]
    reads = list(position_rows(pages))
    if text_reader:
        reads += list(K._rows([(p["i"], p["text"]) for p in pages]))
    import kpi_confirm  # it builds on this module's row reader
    reads = kpi_confirm.apply(reads, pages)
    page_texts = [(p["i"], p["text"]) for p in pages]
    rows, refused = K.period_rows(page_texts, reads=reads)
    if not text_reader:
        return rows, refused
    return merge(K.period_rows(page_texts)[0], rows, refused), refused


def merge(current, pooled, refused):
    """The current reader's rows, with what the second reader adds. A current cell stays unless the
    two readings disagree (blank, and logged). An added cell never changes a period's basis and never
    breaks the balance sheet beside the current cells."""
    differs = {}
    for metric, period, basis, why in refused:
        if why == "printed_values_differ":
            differs.setdefault((metric, "%04d-%02d-%02d" % period), set()).add(basis)
    added = {r["periodEnd"]: r for r in pooled}
    out = {}
    for row in current:
        end, basis = row["periodEnd"], row["isConsolidated"]
        keep = dict(row, cells=dict(row["cells"]))
        for metric in list(keep["cells"]):
            bases = differs.get((metric, end), set())
            if bases and (basis is None or None in bases or ("consolidated" if basis else "standalone") in bases):
                sys.stderr.write("period figure left blank, the two readers disagree: %s %s\n" % (metric, end))
                del keep["cells"][metric], keep[metric]
        new = added.pop(end, None)
        if new and (basis is None or new["isConsolidated"] is None or basis == new["isConsolidated"]):
            if basis is None:
                keep["isConsolidated"] = new["isConsolidated"]
            for metric, cell in new["cells"].items():
                if metric not in row["cells"]:
                    keep["cells"][metric], keep[metric] = cell, new[metric]
            _drop_what_does_not_fit(keep, row["cells"])
        out[end] = keep
    out.update(added)
    return [out[end] for end in sorted(out, reverse=True) if out[end]["cells"]]


def _drop_what_does_not_fit(row, current):
    """An added figure that cannot stand beside the balance sheet total goes; a current one never does."""
    assets = row.get("totalAssets")
    if assets is None:
        return
    for metric in K._BELOW_ASSETS:
        if metric in row["cells"] and row[metric] > assets * 1.005:
            drop = metric if metric not in current else "totalAssets"
            if drop not in current:
                del row["cells"][drop], row[drop]
            if drop == "totalAssets":
                return

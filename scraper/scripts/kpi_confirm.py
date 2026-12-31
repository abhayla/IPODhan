"""Two proofs for a period figure beside a second print (row E-ratio-reserves-read).

A figure printed once is confirmed when the same filing's own net worth, profit and share figures
for that period give it. Where printed figures differ, the ones under a subsidiary's, group company's
or listed peer's heading are set aside. The printed figure is always the one stored."""
import collections
import re

import kpi_table as K
import kpi_table_layout as L

# The inputs of a recomputation, by the label of their row.
_INPUTS = {key: re.compile(K._MARKER + label, re.I) for key, label in (
    ("netWorth", r"(?:(?:restated|closing|total)\s+)?net\s*worth\b(?!\s*(?:per|/))"),
    ("profit", r"(?:(?:restated|net)\s+)*(?:profit(?:\s*/\s*\(?loss\)?)?\s*(?:after\s+tax(?:es)?|for\s+the\s+(?:year|period))"
               r"|pat\b(?!\s*margin))"),
    ("shareCapital", r"(?:paid[\s-]*up\s+)?(?:equity\s+)?share\s+capital\b"),
    ("shares", r"(?:weighted\s+average\s+)?(?:total\s+)?(?:number|no\.?)\s*of\s+(?:equity\s+)?shares\b"),
)}

# A heading line of its own that hands the figures under it to another entity. Prose that only
# mentions a subsidiary is not one.
_OTHER_ENTITY = re.compile(
    r"^\s*(?:[\dIVX]+[.)]\s*)?(?:details\s+of\s+)?(?:our\s+)?(?:(?:direct|indirect|wholly[\s-]*owned)\s+)?"
    r"(?:subsidiar(?:y|ies)|group\s+compan(?:y|ies))(?:\s+of\s+our\s+company)?\s*:?\s*$|^.{0,80}\blisted\s+peers?\s*:\s*$",
    re.I)


# A company's name standing as a line of its own heads that company's section.
_COMPANY_LINE = re.compile(
    r"^(?:[\dIVXivx]+[.)]\s*)?(?!BSE\b|National Stock)[A-Z][A-Za-z&.,'’\-() ]{2,70}?\s(?:Private\s+|Pvt\.?\s+)?(?:Limited|Ltd\.?|LLP)"
    r"\s*(?:\([^)]{0,40}\))?\s*:?$")


def _handed_over(text, issuer):
    """True when a line of `text` heads another entity's section or names another company."""
    lines = [x.strip() for x in text.split("\n")]
    return any(_OTHER_ENTITY.match(x) or (_COMPANY_LINE.match(x) and (x.endswith("LLP") or K._other_company(x, issuer)))
               for x in lines)


# Proof figures come only from the issuer's restated information. A group company's or subsidiary's
# summary is its audited accounts, never restated, so its own table cannot prove itself.
_RESTATED = re.compile(r"\brestated\b", re.I)

_CONFIRMED = ("roe", "ronw", "nav", "reserves")
# Half a unit of the second decimal, with room for the rounding of the inputs.
_RATIO_SLACK = 0.006
_CRORE_SLACK = 0.011


def _inputs(pages, issuer, closed):
    """{(input, period): [(value, basis, page)]}. Money in crore, shares as a count."""
    units = collections.Counter(u for u in (K.detect_unit_detail(p["text"])[0] for p in pages if p["text"])
                                if u in K.UNIT_CRORE)
    usual = units.most_common(1)[0][0] if units else None
    found = collections.defaultdict(list)
    for page in pages:
        text = page["text"]
        if not page["words"] or not re.search(r"20\d{2}", text) or K._NOT_OWN_STATEMENT.search(text) \
                or page["i"] in closed or not _RESTATED.search(text):
            continue
        unit = K.detect_unit_detail(text)[0]
        unit = unit if unit in K.UNIT_CRORE else usual
        if unit is None:
            continue
        rows = L.build_rows(page["words"])
        basis = L.financial_ratios.statement_basis(text)
        plain = [r.text for r in rows]
        for n, (line, _raw) in enumerate(L._figure_lines(rows)):
            if K._pro_forma(plain, n) or K._PRE_BONUS.search(line):
                continue
            line = L.tidy_label(K._normalize_numbers(line))
            for key, label in _INPUTS.items():
                m = label.match(line)
                if not m:
                    continue
                cells = L.split_row(rows[n])[1]
                values = K._values(line[m.end():].lstrip("”\"'’)"), True) \
                    or K._values(" ".join(w[4] for w in cells), True)
                columns = L.value_columns(cells, True)
                if not values or columns is None or len(columns) < len(values):
                    continue
                dates = L.header_columns(rows, n, columns[-len(values):], K._STATEMENT_LINES, issuer)
                for period, value in zip(dates or (), values):
                    if value is not None and period is not None:
                        value = value if key == "shares" else value * K.UNIT_CRORE[unit]
                        found[(key, period)].append((value, basis, page["i"]))
    return found


def _proving_page(metric, period, value, basis, inputs):
    """The page of the net worth that, with the filing's other figures, gives `value`, or None."""
    def of(key, when):
        return [(v, page) for v, b, page in inputs.get((key, when), ()) if basis is None or b in (basis, None)]

    year, month, day = period
    for worth, page in of("netWorth", period):
        if metric in ("roe", "ronw"):
            averages = [(worth + w) / 2 for w, _p in of("netWorth", (year - 1, month, day))]
            for profit, _p in of("profit", period):
                if any(d > 0 and abs(profit / d * 100 - value) <= _RATIO_SLACK for d in [worth] + averages):
                    return page
        elif metric == "nav":
            if any(n > 0 and abs(worth * 1e7 / n - value) <= _RATIO_SLACK for n, _p in of("shares", period)):
                return page
        elif any(abs(worth - capital - value) <= _CRORE_SLACK for capital, _p in of("shareCapital", period)):
            return page
    return None


def _another_entitys(read, text_of, issuer):
    """True when the read's row stands under another entity's heading, on its page or carried over
    from the page before."""
    page, quote = read[4], read[6]
    text = text_of.get(page, "")
    at = text.find(quote)
    above = text if at < 0 else text[:at]
    if _handed_over(above, issuer):
        return True
    return not (issuer and issuer in K._name_key(above)) and _handed_over(text_of.get(page - 1, ""), issuer)


def apply(reads, pages):
    """`reads` (kpi_table._rows tuples) with other entities' differing figures gone and a proving
    place added beside each figure the filing's own numbers give."""
    text_of = {p["i"]: p["text"] for p in pages}
    issuer = K._issuer_key([(p["i"], p["text"]) for p in pages])
    # Pages that take no part in a proof: another entity is named on them or on the two before.
    marked = {i for i, text in text_of.items() if _handed_over(text, issuer)}
    closed = {i for i in text_of if marked & {i, i - 1, i - 2}}
    cells = collections.defaultdict(list)
    for read in reads:
        cells[(read[0], read[1])].append(read)

    def agree(group):
        return all(K._same(group[0][2], r[2], r[7]) for r in group[1:])

    out, single = [], []
    for (metric, period), group in cells.items():
        if not agree(group):
            aside = [r for r in group if _another_entitys(r, text_of, issuer)]
            own = [r for r in group if r not in aside]
            # A differing figure of an account set the kept ones never name may be the right one of it.
            if own and agree(own) and all(a[3] is None or any(k[3] == a[3] for k in own) for a in aside):
                group = own
        out += group
        if metric in _CONFIRMED and agree(group) and K._places([(r[2], r[3], r[4], r[5]) for r in group]) < 2:
            single.append((metric, period, group))
    if not single:
        return out
    inputs = _inputs(pages, issuer, closed)
    for metric, period, group in single:
        for read in group:
            if read[4] in closed:
                continue
            page = _proving_page(metric, period, read[2], read[3], inputs)
            if page is not None:
                out.append(read[:4] + (page, ("recompute",)) + read[6:])
                break
    return out

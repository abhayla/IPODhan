"""Read who holds the company before and after the issue (document reading PR 4b).

Two tables a prospectus prints:

* The SEBI shareholding pattern (categories (A) promoter and promoter group, (B) public,
  (C) non-promoter non-public, then a total). It is the holding BEFORE the issue.
* The pre-issue and post-issue shareholding table of the promoters and the promoter group,
  with sub-totals (A) and (B) and, after the issue, one pair of columns at each end of the
  price band. The upper end is stored, as `promoter_holding_post_pct_at_cap` already does.

Both are reduced to two holder classes that add to 100%: the promoters with their group,
and everyone else. Every figure is tied to the share counts printed beside it; a table that
does not reconcile yields nothing. A blank is better than a wrong holding.
"""

import re

from other_company_tables import another_company_s_pattern, issuer_names

PROMOTER_CLASS = "Promoter and promoter group"
PUBLIC_CLASS = "Public and others"

# Why a read gave nothing. The first is a fact about the document; the rest are misses.
NOT_IN_DOCUMENT = "shareholding_table_not_in_document"
DOES_NOT_RECONCILE = "shareholding_table_does_not_add_up"
TABLES_DISAGREE = "shareholding_tables_disagree"  # two pre/post tables give different holdings
TABLE_EXTRACTION_FAILED = "shareholding_table_extraction_failed"

_PCT_TOLERANCE = 0.02
_SUM_TOLERANCE = 0.05
# A post-issue table may run onto the pages after its header.
_FOLLOW_PAGES = 2

_ZERO_CELL = re.compile(r"^(?:nil|negligible|-+|–|—)$", re.I)
_NUMBER = re.compile(r"^\d+(?:\.\d+)?$")


def number(cell):
    """A printed count or percentage; 0 for Nil or a dash; None for anything else.

    pdfplumber splits a figure wrapped inside its cell ("14,07,50,5\\n00"), so spaces
    and line breaks inside a number are removed."""
    text = re.sub(r"[\s,]", "", str(cell or "")).rstrip("%*#^@")
    if _ZERO_CELL.match(text):
        return 0.0
    return float(text) if _NUMBER.match(text) else None


def _cells(row):
    return [" ".join(str(c).split()) for c in row if c is not None and str(c).strip()]


# A company coming to market has at least this many shares. A smaller "total" is an amount in
# millions or a serial number, never a share count.
_MIN_TOTAL_SHARES = 1000


def _total_count(value):
    return value is not None and value == int(value) and value >= _MIN_TOTAL_SHARES


def _part_count(value):
    """One holder's shares: any whole number, a handful included."""
    return value == int(value)


def _agrees(shares, pct, total_shares):
    return abs(shares * 100.0 / total_shares - pct) <= _PCT_TOLERANCE


# ---------------------------------------------------------------- the SEBI pattern

_PATTERN_LABEL = re.compile(r"^\(?\s*([ABC])\s*\)?$")
_CATEGORY_NAMES = (
    ("A", re.compile(r"^promoters?\s*(?:and|&)\s*promoter\s+group$", re.I)),
    ("B", re.compile(r"^public$", re.I)),
    ("C", re.compile(r"^non[\s-]*promoter[\s\-–]*non[\s-]*public$", re.I)),
)


def _category_row(row):
    """(letter, cells after the category name) for a row of the pattern, else (None, None).
    The name is checked against the letter; a table that lost its letter column is read by name."""
    label = _PATTERN_LABEL.match(row[0])
    if label:
        expected = {"A": r"promot", "B": r"public", "C": r"non.{0,3}promot"}[label.group(1)]
        if len(row) >= 3 and re.search(expected, row[1], re.I):
            return label.group(1), row[2:]
        return None, None
    letter = next((key for key, rx in _CATEGORY_NAMES if rx.match(row[0])), None)
    return (letter, row[1:]) if letter else (None, None)


def _pattern_category(cells, total_shares):
    """(shares, pct) of one pattern row, or None. `cells` follow the category name: holders,
    shares, then columns whose order varies between documents. The percentage is the first
    later figure that agrees with the shares against the table's total."""
    values = [number(c) for c in cells]
    if len(values) < 3 or values[1] is None:
        return None
    shares = values[1]
    if not shares:
        return 0.0, 0.0
    for value in values[2:]:
        if value is not None and value <= 100 and _agrees(shares, value, total_shares):
            return shares, value
    return None


def parse_pattern_table(table):
    """``{"promoter": (shares, pct), "public": (shares, pct)}``, "not_reconciled" or None.

    "public" is category (B) plus (C): everyone who is not a promoter."""
    found, total_row = {}, None
    for raw in table:
        row = _cells(raw)
        if not row:
            continue
        letter, cells = _category_row(row)
        if letter and letter not in found:
            found[letter] = cells
        elif row[0].lower().startswith("total") and len(row) >= 4:
            total_row = row[1:]
    if "A" not in found or "B" not in found:
        return None
    values = [number(c) for c in total_row or []]
    total = values[1] if len(values) > 1 else None
    if not _total_count(total) or any(
            len(c) > 1 and number(c[1]) is not None and not _part_count(number(c[1]))
            for c in found.values()):
        return "not_reconciled"
    found = {key: _pattern_category(cells, total) for key, cells in found.items()}
    if any(v is None for v in found.values()):
        return "not_reconciled"
    other = found.get("C", (0.0, 0.0))
    parts = (found["A"], found["B"], other)
    if (sum(p[0] for p in parts) != total
            or abs(sum(p[1] for p in parts) - 100.0) > _SUM_TOLERANCE):
        return "not_reconciled"
    return {"promoter": found["A"],
            "public": (found["B"][0] + other[0], round(found["B"][1] + other[1], 2))}


# Each letter must carry its own class: "B Promoter Group" is not the public.
_TEXT_CATEGORY = re.compile(
    r"^[ \t]*\(?(?:(A)\)?[ \t]+promoter|(B)\)?[ \t]+public|(C)\)?[ \t]+non[ \t-]*promoter)(.*)$", re.I | re.M)
_TEXT_TOTAL = re.compile(r"^[ \t]*total\b(.*)$", re.I | re.M)
# The parts of class (C), for a print whose own (C) line wraps before its figures.
_TEXT_SUB_C = re.compile(r"^[ \t]*\(C[12]\)[ \t]+shares\b(.*)$", re.I | re.M)


def _nil_row(tokens):
    """A class that holds nothing is printed as dashes in every column."""
    return (sum(1 for token in tokens if _ZERO_CELL.match(token)) >= 3
            and not any(re.search(r"\d", token) for token in tokens))


def _count_before(tokens, accepts):
    """(count, pct) of the first figure in `tokens` that is a whole share count followed by a
    percentage `accepts` agrees with."""
    for count, pct in zip(tokens, tokens[1:]):
        shares, value = number(count), number(pct)
        if shares and value is not None and value <= 100 and "." not in count and accepts(shares, value):
            return shares, value
    return None


def parse_pattern_text(text):
    """The SEBI pattern read from the page's lines, for a table that lost its rows or cut a figure
    at a column edge. Same result as `parse_pattern_table`, or None: the classes must add to the
    total share for share."""
    rows = {}
    for match in _TEXT_CATEGORY.finditer(text):
        letter = (match.group(1) or match.group(2) or match.group(3)).upper()
        rows.setdefault(letter, match.group(4).split())
    if "A" not in rows or "B" not in rows:
        return None
    for total_line in _TEXT_TOTAL.finditer(text):
        whole = _count_before(total_line.group(1).split(), lambda shares, pct: pct == 100.0 and _total_count(shares))
        if not whole:
            continue
        total = whole[0]
        def figure(tokens):
            return (0.0, 0.0) if _nil_row(tokens) else _count_before(tokens, lambda s, p: _agrees(s, p, total))

        parts = {key: figure(tokens) for key, tokens in rows.items()}
        if parts["A"] is None or parts["B"] is None or not parts["A"][0]:
            continue
        other = parts.get("C")
        if "C" not in rows:
            held = [figure(m.group(1).split()) for m in _TEXT_SUB_C.finditer(text)]
            held = [part for part in held if part]
            other = (sum(p[0] for p in held), round(sum(p[1] for p in held), 2))
        other = other or (0.0, 0.0)
        if parts["A"][0] + parts["B"][0] + other[0] != total:
            continue
        return {"promoter": parts["A"],
                "public": (parts["B"][0] + other[0], round(parts["B"][1] + other[1], 2))}
    return None


def _without_unconfirmed_counts(pattern, pages, own_page):
    """A print that cuts every column at the same place still adds up, with every count a digit
    short. The counts are kept only when another page states the same total."""
    total = int(pattern["promoter"][0] + pattern["public"][0])
    whole = re.compile(r"(?<!\d)%d(?!\d)" % total)
    if any(i != own_page and whole.search((t or "").replace(",", "")) for i, t in pages):
        return pattern
    return {key: (None, value[1]) for key, value in pattern.items()}


# ---------------------------------------------------------------- pre and post issue

_PRE_POST_HEADER = re.compile(
    r"pre[\s-]*(?:offer|issue|ipo).*post[\s-]*(?:offer|issue|ipo)", re.I | re.S)
# A section heading may carry its letter: "B. PROMOTER GROUP", "(B) Promoter Group".
_GROUP_HEADER = re.compile(r"^(?:\(?b\)?[.)]?\s*)?promoter[’'s]{0,2}\s+group\b", re.I)
_SUBTOTAL = re.compile(
    r"^(?:grand\s+|sub[\s-]*)?total\s*(?:[-–]\s*|\(\s*|\s)\(?\s*(A|B|A\)?\s*\+\s*\(?B(?:\)?\s*\+\s*\(?[CD])*)\s*\)?$",
    re.I)
_SUFFIX = r"(?:\s*\(\s*[AB+\s]+\))?$"
_PG = r"promoter[’'s]{0,2}\s+group"
_WORDED_SUBTOTALS = (
    ("A", re.compile(r"^total\s+promoters?[’']?s?\s+share\s*holding" + _SUFFIX, re.I)),
    ("B", re.compile(r"^total\s+" + _PG + r"(?:\s+share\s*holding)?" + _SUFFIX, re.I)),
    ("B", re.compile(r"^total\s+promoters\s+group(?:\s+share\s*holding)?" + _SUFFIX, re.I)),
    ("AB", re.compile(r"^total\s+promoters?\s*(?:&|and)\s*" + _PG + r"(?:\s+share\s*holding)?"
                      + _SUFFIX, re.I)),
    ("ALL", re.compile(r"^total\s+share\s*holding$", re.I)),
)


def _subtotal_key(label):
    """"A" promoters, "B" their group, "AB" the two together, "ALL" the table's total."""
    match = _SUBTOTAL.match(label)
    if match:
        key = re.sub(r"[\s()]", "", match.group(1)).upper()
        return {"A+B": "AB"}.get(key, "ALL" if "+" in key else key)
    return next((key for key, rx in _WORDED_SUBTOTALS if rx.match(label)), None)


def post_from_matching_row(tables, promoter):
    """(shares, pct) after the issue from a total row whose "before" figures are exactly the
    promoters' holding the pattern states. The label alone ("Total") could be any sub-group;
    the share count ties it to the promoters and their group. None when no such row."""
    for row in map(_cells, (row for table in tables for row in table)):
        if not row or not row[0].lower().startswith("total"):
            continue
        values = [number(c) for c in row[1:]]
        if len(values) not in (4, 6) or None in values or values[0] != promoter[0]:
            continue
        shares, pct = values[-2:]
        if (abs(values[1] - promoter[1]) <= _PCT_TOLERANCE and _total_count(shares)
                and 0 < pct <= promoter[1]):
            return shares, pct
    return None


def _has_total(table):
    return any(cells and cells[0].lower().startswith("total") for cells in map(_cells, table))


def parse_pre_post_tables(tables):
    """The first reading that reconciles, starting from each table in turn: an unrelated table
    above the holding table must not lend it a sub-total. Also "not_reconciled" or None."""
    outcome = None
    for start in range(len(tables)):
        parsed = parse_pre_post_rows([row for table in tables[start:] for row in table])
        if isinstance(parsed, dict):
            return parsed
        outcome = outcome or parsed
    return outcome


def parse_pre_post_rows(rows):
    """Promoter and promoter group holding before and after, from the table's rows.

    Returns ``{"pre": (shares, pct), "post": (shares, pct) | None, "post_total": n | None}``,
    "not_reconciled", or None when these rows are not such a table. `post` is None when the
    post-issue columns are still to be decided ([●])."""
    subtotals, started, saw_group, diluted = {}, False, False, False
    for raw in rows:
        row = _cells(raw)
        if not row:
            continue
        diluted = diluted or (not subtotals and "diluted" in " ".join(row).lower())
        if not started:
            started = bool(_PRE_POST_HEADER.search(" ".join(row)))
            if not started:
                continue
        # Holdings counted with unexercised options are on another basis than the shares in issue.
        if not subtotals and re.search(r"stock\s+option", " ".join(row), re.I):
            return None
        if started and _PRE_POST_HEADER.search(" ".join(row)):
            continue
        if _GROUP_HEADER.match(row[0]):
            saw_group = True
        key = _subtotal_key(row[0])
        if key is None:
            continue
        subtotals.setdefault(key, row[1:])
        if key == "ALL":
            break
    # A lone "(B)" is some other category unless the group is named or the combined row follows.
    if "A" not in subtotals or "B" not in subtotals or not (saw_group or "AB" in subtotals):
        return None

    def pairs(key):
        values = [number(c) for c in subtotals.get(key, [])]
        return [tuple(values[i:i + 2]) for i in range(0, len(values) - 1, 2)]

    promoters, group, everyone = pairs("A"), pairs("B"), pairs("ALL")
    combined = pairs("AB")
    if not promoters or not group or None in promoters[0] + group[0]:
        return "not_reconciled"
    if everyone:
        all_shares, all_pct = everyone[0]
    elif combined:
        all_shares, all_pct = combined[0]
    else:
        # No total row: the promoters' own pair gives the total, and the group must agree with it.
        all_shares, all_pct = promoters[0]
        if not group[0][0]:
            return "not_reconciled"
    # A total row may stop short of 100% when smaller public holders are not listed.
    if all_shares is None or not all_pct or all_pct > 100 + _SUM_TOLERANCE:
        return "not_reconciled"
    total_shares = all_shares * 100.0 / all_pct
    if not (_total_count(total_shares and round(total_shares)) and _part_count(promoters[0][0])
            and _part_count(group[0][0])):
        return "not_reconciled"
    pre_shares = promoters[0][0] + group[0][0]
    pre_pct = round(promoters[0][1] + group[0][1], 2)
    if not all(_agrees(s, p, total_shares) for s, p in (promoters[0], group[0])):
        return "not_reconciled"
    # The printed combined row is exact; adding two rounded percentages can be out by 0.01.
    if combined:
        if None in combined[0] or combined[0][0] != pre_shares or abs(combined[0][1] - pre_pct) > _PCT_TOLERANCE:
            return "not_reconciled"
        pre_pct = combined[0][1]

    out = {"pre": (pre_shares, pre_pct), "post": None, "post_total": None, "pre_total": None,
           "diluted": diluted}
    # A total row at 100% states every share in issue, so the rest is known too.
    if everyone and everyone[0][1] == 100.0:
        out["pre_total"] = everyone[0][0]
    # Two post-issue pairs for a price band (the upper end is last), one for a fixed price.
    if len(promoters) >= 2 and len(group) >= 2:
        last = min(len(promoters), len(group), 3) - 1
        (a_shares, a_pct), (b_shares, b_pct) = promoters[last], group[last]
        if None not in (a_shares, a_pct, b_shares, b_pct) and a_pct > 0:
            post_total = a_shares * 100.0 / a_pct
            if not _agrees(b_shares, b_pct, post_total):
                return "not_reconciled"
            if not (_total_count(a_shares) and _part_count(b_shares)):
                return "not_reconciled"
            out["post"] = (a_shares + b_shares, round(a_pct + b_pct, 2))
            if len(combined) > last and None not in combined[last]:
                if (combined[last][0] != out["post"][0]
                        or abs(combined[last][1] - out["post"][1]) > _PCT_TOLERANCE):
                    return "not_reconciled"
                out["post"] = combined[last]
            if (len(everyone) > last and everyone[last][0] is not None and everyone[last][1] == 100.0
                    and _agrees(a_shares, a_pct, everyone[last][0])):
                out["post_total"] = everyone[last][0]
    return out


# ---------------------------------------------------------------- the document

def _pattern_page(text):
    # Rotated column headings read as reversed letters, so the category's own name counts too.
    return bool(re.search(r"public", text, re.I) and re.search(r"promoter", text, re.I)
                and re.search(r"category\s+of|shareholding\s+pattern|\(\s*A\s*\+\s*B|yrogetaC|"
                              r"promoter\s*(?:&|and)\s*promoter\s+group|^\s*\(?B\)?\s+public\b", text, re.I | re.M))


def _pre_post_page(text):
    return bool(re.search(r"promoter[’'s]{0,2}\s+group", text, re.I) and _PRE_POST_HEADER.search(text)
                and re.search(r"share\s*holding", text, re.I))


def _row(holder, pre, post):
    return {"holderClass": holder,
            "sharesPre": None if pre is None else pre[0], "pctPre": None if pre is None else pre[1],
            "sharesPost": None if post is None else post[0], "pctPost": None if post is None else post[1]}


def _as_rows(pattern, pre_post, matched=None):
    pre = pattern["promoter"] if pattern else pre_post["pre"]
    if pattern:
        public_pre = pattern["public"]
    else:
        total = pre_post["pre_total"]
        if total is None and pre[1] == 100.0:
            total = pre[0]
        public_pre = (None if total is None else total - pre[0], round(100.0 - pre[1], 2))
    post = pre_post["post"] if pre_post else None
    post = post or matched
    public_post = None
    if post is not None:
        total = pre_post["post_total"] if pre_post and pre_post["post"] else None
        public_post = (None if total is None else total - post[0], round(100.0 - post[1], 2))
    return [_row(PROMOTER_CLASS, pre, post), _row(PUBLIC_CLASS, public_pre, public_post)]


def promoter_group_percentages(rows):
    """``(before, after)`` of the promoter and promoter group class; None where not read."""
    row = next((r for r in rows if r.get("holderClass") == PROMOTER_CLASS), {})
    return row.get("pctPre"), row.get("pctPost")


def extract_shareholding(page_texts, tables_for_page):
    """Return ``(result, reason)``: result ``{"rows", "page"}`` or None with why.

    `page_texts` is the extractor's ``(index, text)`` list; `tables_for_page(i)` gives that
    page's tables. Only pages whose text names such a table pay for table extraction."""
    own = issuer_names(page_texts)
    page_texts = [(i, t) for i, t in page_texts if not another_company_s_pattern(t, own)]
    pattern = pattern_page = pre_post = pre_post_page = matched = matched_page = None
    unreconciled = bad_pattern = False
    indexes = {i for i, _t in page_texts}
    try:
        for index, text in page_texts:
            text = text or ""
            if pattern is None and _pattern_page(text):
                for table in tables_for_page(index) or []:
                    parsed = parse_pattern_table(table)
                    if parsed == "not_reconciled" and index + 1 in indexes and not _has_total(table):
                        # The table's total row is over the page break.
                        parsed = next((r for r in (parse_pattern_table(table + other)
                                                   for other in tables_for_page(index + 1) or [])
                                       if isinstance(r, dict)), parsed)
                    if parsed == "not_reconciled":
                        unreconciled = bad_pattern = True
                    elif parsed:
                        pattern, pattern_page = parsed, index
                        break
                if pattern is None:
                    pattern = parse_pattern_text(text)
                    if pattern:
                        pattern = _without_unconfirmed_counts(pattern, page_texts, index)
                        pattern_page = index
            if (pre_post is None or pre_post["post"] is None) and _pre_post_page(text):
                tables, parsed = [], None
                for follow in range(index, index + _FOLLOW_PAGES + 1):
                    if follow not in indexes:
                        break
                    on_page = tables_for_page(follow) or []
                    tables.extend(on_page)
                    if pattern and matched is None:
                        matched = post_from_matching_row(on_page, pattern["promoter"])
                        matched_page = follow if matched else None
                    parsed = parse_pre_post_tables(tables)
                    if isinstance(parsed, dict):
                        if (pre_post is None or parsed["post"] is not None
                                or pre_post_page == index):
                            if pre_post and pre_post_page != index and abs(pre_post["pre"][1] - parsed["pre"][1]) > _PCT_TOLERANCE:
                                return None, TABLES_DISAGREE
                            pre_post, pre_post_page = parsed, index
                        # A total row over the page break states the shares in issue.
                        if parsed["post"] is not None and parsed["pre_total"] is not None:
                            break
                unreconciled = unreconciled or parsed == "not_reconciled"
            if pattern and pre_post and pre_post["post"]:
                break
    except Exception as err:  # noqa: BLE001 - one table must not cost the whole document
        return None, "%s: %s" % (TABLE_EXTRACTION_FAILED, err)

    # The shares in issue could not be read from the pattern, so a fully diluted holding
    # cannot be told from the holding itself.
    if pattern is None and bad_pattern and pre_post and pre_post["diluted"]:
        pre_post, unreconciled = None, True
    if pattern is None and pre_post is None:
        return None, DOES_NOT_RECONCILE if unreconciled else NOT_IN_DOCUMENT
    if pattern and pre_post and abs(pattern["promoter"][1] - pre_post["pre"][1]) > _PCT_TOLERANCE:
        # The two tables count on different bases (one fully diluted): the pattern is the
        # holding before the issue, and nothing is said about after it.
        pre_post = None
    # A pattern that kept only its percentages must not replace a table that also states the counts.
    if pattern and pattern["promoter"][0] is None and pre_post and pre_post["pre"][0] is not None:
        pattern, pattern_page = None, None
    page = pattern_page if pattern_page is not None else pre_post_page
    if pre_post and pre_post["post"]:
        post_page, matched = pre_post_page, None
    else:
        post_page = matched_page
    return {"rows": _as_rows(pattern, pre_post, matched), "page": page, "post_page": post_page}, None

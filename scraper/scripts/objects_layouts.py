"""Objects-of-the-issue tables the main ruled-table read does not take (row E-read-objects-27dec).

Used only when that read finds nothing, so it can add a list and never changes one. A table here is kept
only when the filing itself proves it: fully priced rows must add up to a net-proceeds figure the chapter
prints; with an unpriced ([bullet]) general-corporate-purposes row, each priced amount must be printed again
on another page. Anything else stays blank.
"""

import re

_CHAPTER_RX = re.compile(r"(?m)^\s*OBJECTS OF THE (?:OFFER|ISSUE)\s*$")
_CHAPTER_PAGES = 6
_HEADER_RX = re.compile(r"particular|purpose|\bobjects?\b|objective", re.I)
_UNIT_RX = re.compile(r"(?:₹|\bRs\.?|\bINR|\bin)\s*(million|lakhs?|lacs?|crores?)\b", re.I)
_FACTOR = {"million": 0.1, "lakh": 0.01, "lakhs": 0.01, "lac": 0.01, "lacs": 0.01, "crore": 1.0, "crores": 1.0}
_AMOUNT_RX = re.compile(r"^(?:₹\s*)?(\d[\d,]*(?:\.\d+)?|\[\s*[●•]?\s*\])\s*(?:\(\d\)|[*^#@$])*$")
_SKIP_CELL_RX = re.compile(r"^(?:\d+(?:\.\d+)?\s*%|[-–—]+)\s*(?:\(\d\)|[*^#@$])*$")
_MARKER_RX = re.compile(r"^(?:\d{1,2}|[A-Ha-h])[.)]?$")
_SUB_ROW_RX = re.compile(r"^\(?(?:[a-h]|[ivx]{1,4})\)\s*(?=\S)")
_TOTAL_RX = re.compile(r"^(?:total\b|net\s+(?:fresh\s+)?(?:offer\s+|issue\s+)?proceeds\b)", re.I)
_REFUSE_RX = re.compile(r"\bgross\b|\(less\)|\bless:|sub[\s-]*total|of\s+which", re.I)
_COST_RX = re.compile(r"\bcost\b|internal\s+accrual|already|incurred|deployed\s+(?:as|till|up\s?to)", re.I)
_GCP_RX = re.compile(r"general\s+corporate", re.I)
_NET_RX = re.compile(
    r"(?im)^[^\n]{0,6}?\bnet\s+(?:fresh\s+)?(?:(?:offer|issue)\s+)?proceeds\b[^\n\d]{0,60}?(?:\(\d\)\s*)?"
    r"(\d[\d,]*\.\d+)\s*$")
_NUMBER_RX = re.compile(r"(?<![\d.,])\d[\d,]*(?:\.\d+)?(?![\d,])")
_MAX_LABEL = 320
_GENERIC_WORDS = frozenset(
    "fund funding towards company expenditure requirement requirements purpose purposes general corporate amount "
    "proceeds issue offer certain full part from with that this year fiscal total lakhs million crore meet availed".split())


def _object_words(text):
    return set(re.findall(r"[a-z]{4,}", text.lower())) - _GENERIC_WORDS


def _printed_for_object(page_texts, skip_pages, amount, label):
    """True when another page prints this amount beside words of this object: an equal number about something
    else proves nothing."""
    words = _object_words(label)
    need = min(2, len(words))
    if not need:
        return False
    for index, text in page_texts:
        if index in skip_pages:
            continue
        lines = (text or "").split("\n")
        for k, line in enumerate(lines):
            if any(_same(_number(n), amount) for n in _NUMBER_RX.findall(line)):
                if len(words & _object_words(" ".join(lines[max(0, k - 2):k + 3]))) >= need:
                    return True
    return False


def _number(token):
    return float(token.replace(",", ""))


def _same(a, b):
    return abs(a - b) <= 0.011


def _clean(label):
    label = re.sub(r"^(?:\d{1,2}[.)]\s+)+", "", label)
    label = re.sub(r"\s*(?:\(\d\)|[*^#@$])+", "", label)
    label = re.sub(r"[\s,;:]*(?:\bto\s+be\s+)?\butili[sz]ed\s+towards\s*:?\s*$", "", label, flags=re.I)
    return re.sub(r"(?:;\s*and|[\s;:,.]+)$", "", label.strip()).strip()


def _split_row(row):
    """(label, amount tokens) of one printed row."""
    cells = [re.sub(r"\s+", " ", c or "").strip() for c in row]
    filled = [c for c in cells if c and not _SKIP_CELL_RX.match(c)]
    if len(filled) > 1 and _MARKER_RX.match(filled[0]):
        filled = filled[1:]
    if not filled or _AMOUNT_RX.match(filled[0]):
        return "", []
    return filled[0], [m.group(1) for m in (_AMOUNT_RX.match(c) for c in filled[1:]) if m]


def _raw_rows(table):
    """(label, tokens, quote) rows below the column headings, then the total row's tokens."""
    rows, total = [], None
    for row in table:
        label, tokens = _split_row(row)
        if not label:
            continue
        if rows and _TOTAL_RX.match(label):
            total = tokens
            break
        if not rows and not tokens:
            continue  # a heading line
        rows.append((label, tokens, " ".join(c.strip() for c in row if c and c.strip())))
    return rows, total


def _with_parents(table):
    """Lettered rows under an unpriced numbered object are its parts: the object is their sum."""
    rows, total = [], None
    parent = None
    for row in table:
        label, tokens = _split_row(row)
        if not label:
            if rows and any(_AMOUNT_RX.match((c or "").strip()) for c in row):
                return None, None  # an amount with no object: the list is not whole
            continue
        if _TOTAL_RX.match(label) and (rows or parent):
            total = tokens
            break
        first = next((c.strip() for c in row if c and c.strip()), "")
        serial = re.match(r"(\d{1,2}|[A-Ha-h])[.)]?(?=\s|$)", first)
        serial = serial.group(1).lower() if serial else ""
        if _SUB_ROW_RX.match(label) and parent is not None:
            if not tokens:
                return None, None
            parent["parts"].append(tokens)
            continue
        if not tokens:
            if _MARKER_RX.match(first):
                parent = {"label": label, "parts": [], "serial": serial}
                rows.append(parent)
            elif rows:
                return None, None  # a named row with no readable amount must not be dropped
            continue
        parent = None
        rows.append({"label": label, "parts": [tokens], "serial": serial})
    out = []
    for r in rows:
        if not r["parts"]:
            return None, None
        out.append((r["label"], r["parts"], r["serial"]))
    return out, total


def _value(tokens, proven_by_total):
    """The one amount a row's figures state, None for [bullet], or False when they cannot be told apart.

    Equal figures (cost and deployment, or amount and year) are one amount. Otherwise only when the caller
    will prove the column against the net proceeds: the last two figures being the same amount."""
    if any(t.startswith("[") for t in tokens):
        return None if all(t.startswith("[") for t in tokens) else False
    values = [_number(t) for t in tokens]
    if not values:
        return False
    if all(_same(v, values[0]) for v in values):
        return values[0]
    if proven_by_total and len(values) > 2 and _same(values[-1], values[-2]):
        return values[-1]
    return False


def _read_table(table, unit, net_values, printed_elsewhere):
    header = " ".join(c or "" for row in table[:8] for c in row)
    body = " ".join(c or "" for row in table for c in row)
    if not _HEADER_RX.search(header) or _REFUSE_RX.search(body):
        return None
    rows, total = _with_parents(table)
    if not rows:
        return None
    priced_all = not any(t.startswith("[") for _l, parts, _q in rows for tokens in parts for t in tokens)
    items = []
    for label, parts, _serial in rows:
        label_read = label
        values = [_value(tokens, priced_all) for tokens in parts]
        if any(v is False for v in values) or (len(values) > 1 and any(v is None for v in values)):
            return None
        amount = None if values[0] is None else round(sum(values), 2)
        if _COST_RX.search(header) and amount is not None:
            figures = [tokens for tokens in parts if len(tokens) < 2]
            if figures:
                return None  # a cost column alone does not say what the issue pays
        label = _clean(label)
        if not label or len(label) > _MAX_LABEL or not label[0].isupper() or "[" in label:
            return None
        items.append({"serial": len(items) + 1, "label": label, "printed_amount": amount, "printed_unit": unit,
                      "amount_cr": None if amount is None else round(amount * _FACTOR[unit], 4),
                      "check": "not_priced_yet" if amount is None else "priced", "quote": label_read})
    priced = [i for i in items if i["printed_amount"] is not None]
    unpriced = [i for i in items if i["printed_amount"] is None]
    has_gcp = any(_GCP_RX.search(i["label"]) for i in items)
    if not priced:
        return None
    if has_gcp and not _GCP_RX.search(items[-1]["label"]):
        return None  # the filings print general corporate purposes last: rows after it belong to another table
    if unpriced:
        if not (len(unpriced) == 1 and _GCP_RX.search(unpriced[0]["label"])):
            return None
        # no total is checked here, so the printed serials must show that no object was lost, the first included
        serials = [serial for _l, _p, serial in rows]
        if serials not in ([str(n) for n in range(1, len(rows) + 1)], list("abcdefgh"[:len(rows)])):
            return None
        if not all(printed_elsewhere(i["printed_amount"], i["label"]) for i in priced):
            return None
        return items
    whole = sum(i["printed_amount"] for i in priced)
    if not any(_same(whole, net) for net in net_values):
        return None
    if total and not any(_same(whole, _number(t)) for t in total if not t.startswith("[")):
        return None
    if not has_gcp and not (len(items) == 1 and total):
        return None
    return items


def _continued(tables_for_page, page, table):
    """A table with no total row that carries on as the first matching table of the next page."""
    own_rows, own_total = _raw_rows(table)
    if own_total is not None or any(_GCP_RX.search(label) for label, _t, _q in own_rows):
        return table  # already closed
    for later in tables_for_page(page + 1):
        header = " ".join(c or "" for row in later[:8] for c in row)
        rows, total = _raw_rows(later)
        if _HEADER_RX.search(header) and rows and total is not None and len(later[0]) >= 2:
            # the next page repeats the column headings: join from its first object row
            start = next(k for k, row in enumerate(later)
                         if _split_row(row)[1] or _MARKER_RX.match((row[0] or "").strip()))
            return table + later[start:]
    return table


def read(page_texts, tables_for_page):
    """{"items", "page"} when exactly one list is proven across the objects chapter, else None."""
    texts = dict(page_texts)
    start = next((i for i, t in page_texts if _CHAPTER_RX.search(t or "")), None)
    if start is None:
        return None
    chapter = [i for i in range(start, start + _CHAPTER_PAGES) if i in texts]
    net_values = [_number(n) for i in chapter for n in _NET_RX.findall(texts[i] or "")]
    cache = {}

    def tables(index):
        if index not in cache:
            cache[index] = tables_for_page(index) if index in texts else []
        return cache[index]

    found = []
    for index in chapter:
        for table in tables(index):
            header = " ".join(c or "" for row in table[:8] for c in row)
            unit = _UNIT_RX.search(header) or _UNIT_RX.search(texts[index] or "")
            if not unit:
                continue

            def printed_elsewhere(amount, label, page=index):
                return _printed_for_object(page_texts, (page,), amount, label)

            items = _read_table(_continued(tables, index, table), unit.group(1).lower(), net_values,
                                printed_elsewhere)
            if items:
                found.append((index, items))
    if not found:
        return None
    if len({tuple(i["printed_amount"] for i in items) for _p, items in found}) > 1:
        return None
    return {"items": found[0][1], "page": found[0][0]}


def read_numbered_text(page_texts, table):
    """The running-text table (`objects_of_offer`'s answer) when its rows carry no ruling lines and the filing
    proves it: rows numbered 1..n, only the last (general corporate purposes) unpriced, and every priced amount
    printed again on another page."""
    if not table or table["state"] != "TABLE" or len(table["items"]) < 3:
        return None
    items, page = table["items"], table["page"]
    priced, last = items[:-1], items[-1]
    if [i["serial"] for i in items] != list(range(1, len(items) + 1)):
        return None
    if not all(i["quote"].startswith("%d." % i["serial"]) for i in items):
        return None
    if last["check"] != "not_priced_yet" or not _GCP_RX.search(last["label"]):
        return None
    if any(i["check"] != "priced" for i in priced):
        return None
    for i in items:
        label = i["label"]
        if len(label) > _MAX_LABEL or not label[0].isupper() or re.search(r"particulars|\[|\bamount\b", label, re.I):
            return None
    first_page = dict(page_texts).get(page) or ""
    for i in priced:
        # a row read from the table's second page must not prove itself
        skip = (page,) if i["quote"][:30] in first_page else (page, page + 1)
        if not _printed_for_object(page_texts, skip, i["printed_amount"], i["label"]):
            return None
    return {"items": items, "page": page}

"""The ISIN an offer document states for the company's OWN equity shares, or nothing.

It gives a page link its second source (OD-252) and feeds identity matching, so it is strict: a sentence
that names the company (or the ISIN definitions row), an equity security type, a right check digit, and no
other equity ISIN anywhere in the document.
"""

import re

_ISIN = r"INE[0-9A-Z]{8}[0-9]"
_ANY_ISIN = re.compile(r"(?<![0-9A-Z])(%s)(?![0-9A-Z])" % _ISIN)

# Sentences read from real offer documents (tests/fixtures/company-isin). The ISIN may be quoted.
_VALUE = r' ?:? ?[\"“]?(%s)\b' % _ISIN
_NAMES_ITS_OWN = r"(?:equity shares? bears? (?:an )?isin(?: no\.?)?|isin|international securities identification number" \
    r"(?: \([\"“]?isin[\"”]?\))?)(?: is)?"
# "Our company", and the ISIN definitions row, can only mean the issuer.
_OWN = [re.compile(p + _VALUE, re.I) for p in (
    r"\bour company[’'`]s " + _NAMES_ITS_OWN,
    r"\bisin[\"”]? international securities identification number"
    r"(?:[,.]? in this case,? being| of the equity shares of our company being| of our company(?: i\.e\.| being)|, being| is)?",
    r"\binternational securities identification number,? in this case,? being",
)]
# "The company" can be a company the section is about, so these are refused near a group or subsidiary mention.
_OWN_IF_NOT_SOMEONE_ELSE = [re.compile(p + _VALUE, re.I) for p in (
    r"\bthe company[’'`]s " + _NAMES_ITS_OWN,
    r"\bthe isin of the company is",
)]

_SOMEONE_ELSE = re.compile(r"group compan|subsidiar|associate compan|joint venture|peer compan|promoter|holding compan", re.I)
_LOOKBACK = 200
# Positions 8-9 of an Indian ISIN are the security type; 01 is an equity share (04 preference, 07/08 debt).
_EQUITY_TYPE = "01"


def check_digit_ok(isin):
    """ISO 6166: letters become 10..35, then Luhn over the digit string."""
    digits = "".join(str(int(ch, 36)) for ch in isin)
    total = 0
    for position, ch in enumerate(reversed(digits)):
        doubled = int(ch) * (2 if position % 2 else 1)
        total += doubled // 10 + doubled % 10
    return total % 10 == 0


def _equity(isin):
    return isin[7:9] == _EQUITY_TYPE and check_digit_ok(isin)


def read_company_isin(page_texts):
    """`{"isin", "page", "quote", "reason"}`; `isin` is None unless one equity ISIN is proven the company's."""
    seen, own = [], None
    for index, text in page_texts:
        flat = re.sub(r"\s+", " ", text or "")
        for match in _ANY_ISIN.finditer(flat):
            isin = match.group(1)
            if _equity(isin) and isin not in seen:
                seen.append(isin)
        if own is None:
            own = _own_statement(flat, index)
    if len(seen) > 1:
        return _nothing("two_different_equity_isins: %s" % ", ".join(seen))
    if own is None:
        return _nothing("isin_not_stated_for_the_company" if seen else "isin_not_printed")
    return own


def _own_statement(flat, index):
    for patterns, guarded in ((_OWN, False), (_OWN_IF_NOT_SOMEONE_ELSE, True)):
        for pattern in patterns:
            for match in pattern.finditer(flat):
                before = flat[max(0, match.start() - _LOOKBACK):match.start()]
                if guarded and _SOMEONE_ELSE.search(before):
                    continue
                if _equity(match.group(1).upper()):
                    return {"isin": match.group(1).upper(), "page": index, "quote": match.group(0), "reason": None}
    return None


def _nothing(reason):
    return {"isin": None, "page": None, "quote": None, "reason": reason}


def emit_company_isin(page_texts, emit):
    """Field `isin`: the page and the quoted sentence travel with it. Nothing found is a miss, never a failure."""
    answer = read_company_isin(page_texts)
    if answer["isin"]:
        emit.put("isin", answer["isin"], answer["page"], "isin_company_equity_share", (True, answer["quote"]))
    else:
        emit.null("isin", answer["reason"])

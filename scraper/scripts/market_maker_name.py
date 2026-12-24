"""The SME market maker's name, from the sentences in which an offer document appoints one.

Only a sentence that says who the market maker is counts, so a lead manager or other intermediary named
nearby is never taken. Different names in one document give nothing. Takes [(page index, text)] and
returns {"value", "page", "quote"} or None. Pure: no I/O.
"""
import re

_SCAN_PAGES = 40
_SUFFIX = r"(?:(?:Private|Pvt\.?|\(P\))\s+)?(?:Limited|Ltd\b\.?|LLP)"
_NOT_SUFFIX = r"(?!(?:Private|Pvt|Limited|Ltd|LLP)\b)"
_WORD = _NOT_SUFFIX + r"(?:[A-Z(][A-Za-z0-9&.'()\-]*|and|&|-)"
_COMPANY = (_NOT_SUFFIX + r"[A-Z][A-Za-z0-9&.'\-]*(?:\s+" + _WORD + r")*?\s+(?:" + _SUFFIX
            + r"|Securities(?=[\u201d\"]))")
# Every company of a list, so a second market maker is never dropped.
_NAME = (r"(?:M/s\.?\s*)?(?P<name>" + _COMPANY + r"(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s+&\s+)(?:M/s\.?\s*)?"
         + _COMPANY + r")*)")
# Only the market maker's own wording may stand between its title and "in this case".
_OWN_WORDS = (r"(?:\(s\)|s\b)?(?:\s+(?i:to\s+the\s+(?:issue|offer)|of\s+(?:the|our)\s+company"
              r"|appointed\s+by\s+our\s+company(?:\s+from\s+time[\s-]to[\s-]time)?))?")
_PATTERNS = [re.compile(p) for p in (
    _NAME + r"\s+will\s+act\s+as\s+(?:the\s+)?(?:sole\s+)?(?i:market\s+maker)",
    _NAME + r"\s+is\s+the\s+sole\s+(?i:market\s+maker)",
    r"(?i:market\s+maker)" + _OWN_WORDS + r"\s*,?\s*(?i:in\s+this\s+case)[\s,]+(?i:being|is)\s*[\u201c\"]?\s*" + _NAME,
    r"(?i:subscription\s+by\s+the\s+market\s+maker)\s*,\s*" + _NAME,
    r"(?i:market\s+maker\s+appointed\s+by\s+our\s+company\s+from\s+time[\s-]to[\s-]time)\s+" + _NAME + r"\s*,\s*(?i:having\s+SEBI)",
)]
# Words of the term column that the page text runs in before the name.
_BEFORE_NAME = re.compile(r"^(?:(?:CDPs|RTAs\.?|Term\s+Description|Designated|Market\s+Maker(?:\(s\))?|Market|Maker|and)\s+)+")
_INSIDE_NAME = re.compile(r"\s+Market\s+Maker(?=\s+(?:Private|Pvt|Limited|Ltd))")
_ENDS_A_COMPANY = re.compile(r"\b(?:Limited|Ltd\.?|LLP)\s*$")


def _key(name):
    text = re.sub(r"[^a-z0-9]+", " ", name.lower())
    return text.replace(" pvt ", " private ").replace(" ltd", " limited").replace(" ", "")


def read_market_maker_name(page_texts):
    found = {}
    for index, text in page_texts[:_SCAN_PAGES]:
        flat = " ".join((text or "").split())
        for rx in _PATTERNS:
            for match in rx.finditer(flat):
                # A company that runs straight into this one means the cells are glued together.
                if _ENDS_A_COMPANY.search(flat[:match.start("name")]):
                    return None
                name = _BEFORE_NAME.sub("", _INSIDE_NAME.sub("", match.group("name"))).strip()
                if len(name.split()) < 2 or re.search(r"\bMaker\b", name) or re.match(_SUFFIX, name):
                    return None
                found.setdefault(_key(name), {"value": name, "page": index, "quote": match.group(0)})
    return next(iter(found.values())) if len(found) == 1 else None

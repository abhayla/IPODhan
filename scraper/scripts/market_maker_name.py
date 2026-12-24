"""The SME market maker's name, from the sentences in which an offer document appoints one.

Only a sentence that says who the market maker is counts, so a lead manager or other intermediary named
nearby is never taken. Different names in one document give nothing. Takes [(page index, text)] and
returns {"value", "page", "quote"} or None. Pure: no I/O.
"""
import re

_SCAN_PAGES = 40
_SUFFIX = r"(?:(?:Private|Pvt\.?|\(P\))\s+)?(?:Limited|Ltd\b\.?|LLP)"
_WORD = r"(?:[A-Z(][A-Za-z0-9&.'()\-]*|and|&|-)"
_NAME = r"(?:M/s\.?\s*)?(?P<name>[A-Z][A-Za-z0-9&.'\-]*(?:\s+" + _WORD + r")*?\s+(?:" + _SUFFIX + r"|Securities(?=[\u201d\"])))"
_PATTERNS = [re.compile(p) for p in (
    _NAME + r"\s+will\s+act\s+as\s+(?:the\s+)?(?:sole\s+)?(?i:market\s+maker)",
    _NAME + r"\s+is\s+the\s+sole\s+(?i:market\s+maker)",
    r"(?i:market\s+maker)(?:(?!Agency|Registrar|Banker|Bank\b)[^.]){0,90}?(?i:in\s+this\s+case)[\s,]+(?i:being|is)\s*[\u201c\"]?\s*" + _NAME,
    r"(?i:subscription\s+by\s+the\s+market\s+maker)\s*,\s*" + _NAME,
    r"(?i:market\s+maker\s+appointed\s+by\s+our\s+company\s+from\s+time[\s-]to[\s-]time)\s+" + _NAME + r"\s*,\s*(?i:having\s+SEBI)",
)]
# Words of the term column that the page text runs into the name.
_BEFORE_NAME = re.compile(r"^.*(?:Market\s+Maker(?:\(s\))?|Designated(?:\s+Market)?|RTAs\.?|\bMaker|Term\s+Description)\s+")
_INSIDE_NAME = re.compile(r"\s+Market\s+Maker(?=\s+(?:Private|Pvt|Limited|Ltd))")


def _key(name):
    text = re.sub(r"[^a-z0-9]+", " ", name.lower())
    return text.replace(" pvt ", " private ").replace(" ltd", " limited").replace(" ", "")


def read_market_maker_name(page_texts):
    found = {}
    for index, text in page_texts[:_SCAN_PAGES]:
        flat = " ".join((text or "").split())
        for rx in _PATTERNS:
            for match in rx.finditer(flat):
                name = _BEFORE_NAME.sub("", _INSIDE_NAME.sub("", match.group("name"))).strip()
                if len(name.split()) < 2:
                    continue
                found.setdefault(_key(name), {"value": name, "page": index, "quote": match.group(0)})
    return next(iter(found.values())) if len(found) == 1 else None

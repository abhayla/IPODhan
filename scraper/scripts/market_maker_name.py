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
# A name that runs on to "who", "having SEBI" or a full stop is whole; anything else may be half a list.
_ENDS = r"(?=\s*[\u201d\"]?\s*(?:$|[.;)]|who\b|,?\s*(?i:having\s+SEBI)|Market\s+Mak(?:er|ing)\s+(?:The\b|Reserv)))"
# (pattern, whether the sentence itself fixes where the name starts)
_PATTERNS = [(re.compile(p), starts_clean) for p, starts_clean in (
    (_NAME + r"\s+will\s+act\s+as\s+(?:the\s+)?(?:sole\s+)?(?i:market\s+maker)", False),
    (_NAME + r"\s+is\s+the\s+sole\s+(?i:market\s+maker)", False),
    (r"(?i:market\s+maker)" + _OWN_WORDS + r"\s*,?\s*(?i:in\s+this\s+case)[\s,]+(?i:being|is)\s*[\u201c\"]?\s*"
     + _NAME + _ENDS, True),
    (r"(?i:subscription\s+by\s+the\s+market\s+maker)\s*,\s*" + _NAME + _ENDS, True),
    (r"(?i:market\s+maker\s+appointed\s+by\s+our\s+company\s+from\s+time[\s-]to[\s-]time)\s+" + _NAME
     + r"\s*,\s*(?i:having\s+SEBI)", True),
)]
# Words of the term column that the page text runs in before the name.
_BEFORE_NAME = re.compile(r"^(?:(?:CDPs|RTAs\.?|and|Term\s+Description|Designated(?:\s+Market(?:\s+Maker)?)?"
                          r"|Market\s+Maker(?:\(s\))?|Maker)\s+)+")
# What may stand right before a name that no sentence opening fixes.
_NAME_MAY_FOLLOW = re.compile(
    r"(?:^|[.;:]|[\u201c\"](?:Designated)?|In\s+our\s+case,|Designated\s+Market(?:\s+Maker)?"
    r"|Market\s+Maker(?:\(s\))?|Term\s+Description)\s*(?:M/s\.?\s*)?$")
# A table label or another intermediary's title inside the text means it is not just a name.
_NOT_IN_A_NAME = re.compile(
    r"\b(?:Lead|Manager|Registrar|Intermediaries|Registered|Bidders|Applicants|Issue|Offer|Underwriter|Syndicate"
    r"|Banker|Designated|Maker|Making)\b|\bMarket\s+(?:Private|Pvt|Limited|Ltd)")
_INSIDE_NAME = re.compile(r"\s+Market\s+Maker(?=\s+(?:Private|Pvt|Limited|Ltd))")


def _key(name):
    text = re.sub(r"[^a-z0-9]+", " ", name.lower())
    return text.replace(" pvt ", " private ").replace(" ltd", " limited").replace(" ", "")


def read_market_maker_name(page_texts):
    found = {}
    for index, text in page_texts[:_SCAN_PAGES]:
        flat = " ".join((text or "").split())
        for rx, starts_clean in _PATTERNS:
            for match in rx.finditer(flat):
                raw = _INSIDE_NAME.sub("", match.group("name"))
                name = _BEFORE_NAME.sub("", raw).strip() if not starts_clean else raw.strip()
                start = match.start("name") + match.group("name").find(name.split()[0]) if name else 0
                before = flat[:start]
                if not starts_clean and not _NAME_MAY_FOLLOW.search(before):
                    continue
                if len(name.split()) < 2 or _NOT_IN_A_NAME.search(name) or re.match(_SUFFIX, name):
                    continue
                found.setdefault(_key(name), {"value": name, "page": index, "quote": match.group(0)})
    return next(iter(found.values())) if len(found) == 1 else None

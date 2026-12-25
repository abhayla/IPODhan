"""Whether an offer document states that this offer has no anchor investor portion.

Only a printed statement about this offer counts. A missing anchor letter, the definitions every
document prints and a conditional sentence ("if the offer has no anchor portion") say nothing.
Pure: takes the extractor's page_texts, [(page index, text)].
"""
import re

NO_ANCHOR_REASON = "offer_has_no_anchor_portion"

_PORTION = r"anchor\s+(?:investors?['\u2019]?\s+)?portion"
_STATEMENT_RX = re.compile(
    r"\b(?:the|this)\s+(?:offer|issue)\s+(?:does\s+not\s+(?:have|include|contain)|has\s+no|will\s+not\s+have)\s+"
    r"(?:an?\s+|any\s+)?" + _PORTION +
    r"|\bthere\s+is\s+no\s+" + _PORTION + r"\s+in\s+(?:the|this)\s+(?:present\s+)?(?:offer|issue)\b", re.I)
_BEFORE_RX = re.compile(r"\b(?:if|where|whether|unless|in\s+case|in\s+the\s+event)\b[^.;]*$", re.I)
_AFTER_RX = re.compile(r"^[^.;]{0,80}?\b(?:if|unless|in\s+case|in\s+the\s+event)\b", re.I)


def read_no_anchor_page(page_texts):
    """The first page that states it, or None."""
    for index, text in page_texts:
        flat = " ".join((text or "").split())
        for match in _STATEMENT_RX.finditer(flat):
            if not _BEFORE_RX.search(flat[:match.start()]) and not _AFTER_RX.match(flat[match.end():]):
                return index
    return None

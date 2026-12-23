"""Whether a pre-IPO placement happened, as the offer document states it.

Only a sentence about the company itself answers. Definitions, plans ("may consider"), "if any"
wording, reporting undertakings and other issuers' footnotes say nothing and stay blank.
"""
import re

FINAL_DOC_TYPES = ("RHP", "PROSPECTUS")

_PLACEMENT = r"pre\s?-?\s?ipo placement"
_SELF = r"(?:our company|the company|we)\s?,?\s+"
_NOT_DONE = re.compile(
    _SELF + r"(?:"
    r"(?:has|have) not (?:undertaken|made|completed)|did not (?:undertake|make|complete)|"
    r"(?:is|are) not (?:contemplating|proposing)(?: to (?:undertake|make))?|"
    r"(?:do|does) not (?:propose|intend|contemplate)(?: to (?:undertake|make))?"
    r") (?:a |an |any )?" + _PLACEMENT + r"(?!\s*(?:other than|except|apart from|save))", re.I)
# The gap may cross "Rs. 990.00 million" but never a sentence end followed by a capital.
_SAME_SENTENCE = r"(?:(?![.;]\s+[A-Z])(?!\bnot\b).){0,300}?"
_DONE = re.compile(
    r"(?:our company|the company)(?:\s?,[^.;]{0,80},)? has(?:\s?,[^.;]{0,80},)? (?:undertaken|completed) (?:a |the )?"
    r"(?:" + _PLACEMENT + r"|private placement" + _SAME_SENTENCE + r"\(\s?(?:the )?[\"\u201c]" + _PLACEMENT + r")",
    re.I)
_CONDITION = re.compile(r"\b(?:if|in case|in the event|where|whether)\b[^.;]{0,60}$", re.I)


def _normalise(text):
    return re.sub(r"\s+", " ", re.sub(r"[\u2010-\u2015]", "-", text or ""))


def _first_page(pages, pattern):
    for index, text in pages:
        for match in pattern.finditer(text):
            if not _CONDITION.search(text[:match.start()]):
                return index
    return None


def read(page_texts):
    """(value, page, reason): True / False, or None with why the document gives no answer."""
    pages = [(i, _normalise(t)) for i, t in page_texts]
    done, not_done = _first_page(pages, _DONE), _first_page(pages, _NOT_DONE)
    if done is not None and not_done is not None:
        return None, done, "pre_ipo_placement_statements_conflict"
    if done is not None:
        return True, done, None
    if not_done is not None:
        return False, not_done, None
    return None, None, "statement_not_found"

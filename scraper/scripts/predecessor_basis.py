"""Which of a filing's years are a predecessor business's figures, or combine it with the company.

Only a sentence of the filing itself that says "figures for <years> represent ..." counts. Anything else,
including the word "combined" used for a group or a holding, is no statement and the page shows no note.
"""
import re

_YEAR = r"(?:(?:financial\s+years?|fiscals?(?:\s+years?)?|FY)\s*)?20\d\d(?:\s*[-\u2013]\s*\d{2,4})?"
_CLAUSE = re.compile(
    r"\bfigures\s+(?:for|of)\s+(?:the\s+)?"
    r"(?P<years>%s(?:\s*(?:,|and|&|to)\s*%s)*)\s+"
    r"(?:represent|represents|pertain\s+to|relate\s+to|are)\s+(?:the\s+)?"
    r"(?P<combined>combined\s+)?"
    r"(?:restated\s+)?(?:financial\s+)?(?:results|figures|information|statements|financials)\s+of\s+"
    % (_YEAR, _YEAR), re.I)
_PREDECESSOR = re.compile(
    r"(?:the\s+)?(?:erstwhile\s+)?(?:predecessor\s+)?"
    r"(?P<kind>(?:sole\s+)?proprietorship|proprietary\s+concern|partnership\s+firm|predecessor)", re.I)
# A combined-results sentence counts only when that sentence itself names the earlier business.
_EARLIER_BUSINESS = re.compile(r"proprietor|proprietary\s+concern|partnership\s+firm|predecessor|erstwhile", re.I)
_SENTENCE_END = re.compile(r"(?<!\bMr)(?<!\bMrs)(?<!\bMs)(?<!\bDr)(?<!M/s)(?<!\bPvt)(?<!\bSt)[.!?]\s+(?=[A-Z\u2022\u201c\"])")
_ONE_YEAR = re.compile(r"(20\d\d)(?:\s*[-\u2013]\s*(\d{2,4}))?")
_RANGE_WORD = re.compile(r"\bto\b", re.I)


def _years(text):
    """'2023-24 and 2024-25' -> the years each ends in; '2023-24 to 2025-26' -> every year from first to last."""
    years, last_end = [], 0
    for token in _ONE_YEAR.finditer(text):
        start, end = token.group(1), token.group(2)
        year = 2000 + int(end[-2:]) if end else int(start)
        if years and _RANGE_WORD.search(text, last_end, token.start()):
            years.extend(range(years[-1] + 1, year))
        years.append(year)
        last_end = token.end()
    return years


def _sentence(flat, start, end):
    """The sentence of `flat` that holds flat[start:end]."""
    before = [m.end() for m in _SENTENCE_END.finditer(flat, 0, start)]
    after = _SENTENCE_END.search(flat, end)
    return flat[before[-1] if before else 0:after.start() if after else len(flat)]


def _kind(word):
    word = word.lower()
    if "propriet" in word:
        return "proprietorship"
    return "partnership firm" if "partnership" in word else "predecessor business"


def read(page_texts):
    """{"predecessorYears", "combinedYears", "predecessor", "page"} (page 1-based), or None."""
    earlier, combined, kind, page = set(), set(), None, None
    for index, text in page_texts:
        flat = re.sub(r"\s+", " ", text or "")
        for clause in _CLAUSE.finditer(flat):
            if clause.group("combined"):
                near = _EARLIER_BUSINESS.search(_sentence(flat, clause.start(), clause.end()))
                if not near:
                    continue
                combined.update(_years(clause.group("years")))
                word = near.group(0)
            else:
                owner = _PREDECESSOR.match(flat, clause.end())
                if not owner:
                    continue
                earlier.update(_years(clause.group("years")))
                word = owner.group("kind")
            if kind in (None, "predecessor business"):
                kind = _kind(word)
            page = page if page is not None else index + 1
    if not earlier and not combined:
        return None
    return {"predecessorYears": sorted(earlier), "combinedYears": sorted(combined - earlier),
            "predecessor": kind, "page": page}

"""The fresh issue amount of a final document whose cover leaves it as [●] (row E-fresh-issue-amount-unread).

The amount is then printed only in the body: in Definitions ("Fresh Issue: the fresh issue of up to [●] Equity
Shares ... aggregating up to ₹ 2,000.00 million") and in The Offer / The Issue table. It is read only when two
pages state it and every statement of it in the document is the same figure.
"""
import re

import pre_ipo_placement

_PAGE_SECTION_RX = re.compile(r"(?m)^\s*(?:SUMMARY OF )?THE (?:OFFER|ISSUE)\s*$")
_AMOUNT = r"aggregating\s+(?:up\s?to\s+)?(?:₹|Rs\.?|INR)\s?([\d,]+(?:\.\d+)?)\s?(million|lakhs?|lacs?|crores?)\b"
# "Fresh Issue" (or "fresh issue of up to ... Equity Shares"), then its own "aggregating": nothing that starts
# another part of the offer, a placement or a new sentence may stand between.
_STATEMENT_RX = re.compile(
    r"fresh\s+issue\b(?:\s*\^?\s*\(\d\))?\*?"
    r"((?:(?!offer\s+for\s+sale|pre[\s-]?ipo|placement|reservation|net\s+(?:offer|issue)|aggregat)[^;]){0,220}?)"
    + _AMOUNT, re.I)
# The same statement with its amount still to be filled in.
_UNFILLED_RX = re.compile(
    r"fresh\s+issue\b(?:\s*\^?\s*\(\d\))?\*?"
    r"(?:(?!offer\s+for\s+sale|pre[\s-]?ipo|placement|reservation|net\s+(?:offer|issue)|aggregat)[^;]){0,220}?"
    r"aggregating\s+(?:up\s?to\s+)?(?:₹|Rs\.?|INR)\s?\[", re.I)
# A limit the shareholders or board approved is not the size of the issue.
_APPROVAL_RX = re.compile(r"authori[sz]|resolution|section\s+62|shareholders?\b.{0,60}approv|board.{0,60}approv", re.I)
_SHARES_RX = re.compile(r"equity\s+shares", re.I)
# The fresh part may still shrink by a placement made before filing with the RoC.
_REDUCIBLE_RX = re.compile(
    r"pre[\s-]?ipo\s+placement[^.]{0,300}?(?:fresh\s+issue)[^.]{0,120}?reduced|"
    r"fresh\s+issue[^.]{0,200}?reduced[^.]{0,200}?pre[\s-]?ipo\s+placement|"
    r"pre[\s-]?ipo\s+placement[^.]{0,300}?reduced\s+from\s+the\s+(?:size\s+of\s+the\s+)?fresh\s+issue", re.I)


def read(page_texts):
    """{"value", "unit", "page"} or {"reason"}."""
    values, pages, in_offer_section = set(), [], False
    for index, text in page_texts:
        flat = re.sub(r"\s+", " ", text or "")
        if _UNFILLED_RX.search(flat):
            return {"reason": "fresh_issue_amount_left_unfilled_elsewhere"}
        for match in _STATEMENT_RX.finditer(flat):
            sentence = flat[max(0, match.start() - 160):match.start()].rsplit(". ", 1)[-1]
            if not _SHARES_RX.search(match.group(1)) or _APPROVAL_RX.search(sentence + match.group(0)):
                continue
            unit = match.group(3).lower().rstrip("s").replace("lac", "lakh")
            values.add((float(match.group(2).replace(",", "")), unit))
            pages.append(index)
            in_offer_section = in_offer_section or bool(_PAGE_SECTION_RX.search(text))
    if not values:
        return {"reason": "fresh_issue_amount_not_stated_in_body"}
    if len(values) > 1:
        return {"reason": "fresh_issue_amounts_differ_between_pages"}
    if len(set(pages)) < 2 or not in_offer_section:
        return {"reason": "fresh_issue_amount_stated_once"}
    everything = " ".join(re.sub(r"\s+", " ", t or "") for _i, t in page_texts)
    if _REDUCIBLE_RX.search(everything) and pre_ipo_placement.read(page_texts)[0] is not False:
        return {"reason": "fresh_issue_reducible_by_pre_ipo_placement"}
    value, unit = values.pop()
    return {"value": value, "unit": unit, "page": pages[0]}

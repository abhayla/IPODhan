"""Promoter and promoter group holding AFTER the issue (row E-post-issue-holding).

The printed figure comes first. It is refused when it disagrees with the share counts printed
for it (Airpro printed 68.12% for 84,22,720 of 1,25,01,970 shares, which is 67.37%).

Otherwise it is worked out, only from counts the same document prints: (promoter and group
shares before the issue, less the shares they sell) over the shares after the issue, and only
when the seller list adds up to the whole offer for sale. The page calls the figure expected
until the IPO lists. An unpriced offer document prints neither the figure nor the count after
the issue; that is reported as a fact about the document, so the page can say so.

Pure: no I/O.
"""
import re
from fractions import Fraction

AWAITS_PRICE = "post_issue_holding_awaits_price"
NOT_READ = "no_post_issue_holding_in_the_table"
INPUTS_NOT_PROVEN = "post_issue_holding_inputs_not_proven"
DISAGREES = "printed_percentage_disagrees_with_share_counts"

_PCT_TOLERANCE = 0.05
_SELLING_HOLDERS = ("PROMOTER", "PROMOTER_GROUP")
_PLACEHOLDER_RX = re.compile(r"\[\s*[\u25cf\u2022]?\s*\]")
_UNPRICED_RX = re.compile(
    r"price\s+of\s+(?:\u20b9|`|Rs\.?)\s*\[\s*[\u25cf\u2022]?\s*\]|\[\s*[\u25cf\u2022]\s*\]\s*per\s+equity\s+share", re.I)
_COVER_PAGES = 6
_POST_HOLDING_RX = re.compile(r"post[\s\-\u2013]*(?:issue|offer|ipo)[^\n]{0,60}(?:share|holding)|share[\s\-]*holding[^\n]{0,60}post[\s\-\u2013]*(?:issue|offer|ipo)", re.I)
_COUNT = r"(\d[\d,]{2,})"
_PCT = r"(\d{1,3}\.\d{1,2})\s*%?"
# The combined row of a pre and post issue table that the table reader could not take: "Promoter and
# Promoter Group", "Total Promoters & Promoters Group (A+B) *" or "Total (A+B)".
_GROUP_ROW_RX = re.compile(
    r"^[ \t]*(?:total[ \t]+(?:of[ \t]+)?)?(?:promoters?[ \t]*(?:and|&)[ \t]*promoters?[ \t]+group(?:[ \t]*\([^)\n]*\))?"
    r"|\(a[ \t]*\+[ \t]*b\))[ \t*^#]*"
    r"[ \t]" + _COUNT + r"[ \t]+" + _PCT + r"[ \t]+" + _COUNT + r"[ \t]+" + _PCT + r"[ \t*^#]*$", re.I | re.M)
# "our Promoters and Promoter Group will collectively hold approximately 67.19 % of our post-Issue ..."
_SENTENCE_RX = re.compile(
    r"promoters?\s+(?:and|&)\s+(?:(?:the|our|members|of)\s+){0,3}promoters?\s+group\s+(?:members\s+)?(?:will|shall)\s+"
    r"(?:(?:continue\s+to|collectively|together|jointly)\s+){0,2}(?:hold|own)\s+(?:approximately\s+)?"
    r"(\d{1,3}\.\d{1,2})\s*%\s+(?:of\s+)?(?:the\s+|our\s+)?(?:fully\s+diluted\s+)?post[\s\-\u2013]*(?:issue|offer|ipo)", re.I)
# "Post this Offer, our Promoter and Promoter Group will collectively own 66.07 % of our equity ..."
_SENTENCE_LEAD_RX = re.compile(
    r"(?:post\s+(?:this|the)\s+(?:issue|offer)|(?:following|after|upon)\s+(?:the\s+)?completion\s+of\s+(?:this|the)\s+"
    r"(?:issue|offer)),?\s+our\s+promoters?\s+(?:and|&)\s+promoters?\s+group\s+(?:will|are\s+expected\s+to)\s+"
    r"(?:(?:collectively|together)\s+)?(?:hold|own)\s+(?:approximately\s+)?(\d{1,3}\.\d{1,2})\s*%"
    # Of the shares themselves: a share of voting rights or a diluted basis is another figure.
    r"\s+of\s+(?:our|the)\s+(?:(?:post[\s\-]*(?:issue|offer)|outstanding|issued|paid[\s\-]*up)\s+){0,3}equity\s+share", re.I)
# The pre-issue half of the combined row, when the post-issue cells are not figures yet or not readable.
_PRE_ROW_RX = re.compile(
    r"^[ \t]*(?:(?:total[ \t]+)?promoters?[ \t]*(?:and|&)[ \t]*promoters?[ \t]+group|(total[ \t]*\(a[ \t]*\+[ \t]*b\)))"
    r"[ \t]+" + _COUNT + r"[ \t]+" + _PCT, re.I | re.M)
# "(A+B)" means promoters plus group only under a part B headed as the promoter group.
_PART_B_GROUP_RX = re.compile(
    r"^[ \t]*(?:\(?b\)?[.)]?[ \t]*)?promoters?[\u2019']?[ \t]*group(?:[ \t]*\(b\))?[ \t]*:?[ \t]*$", re.I | re.M)
# A part A total after the heading means the heading was a sub-heading of part A, not part B's.
_OTHER_HOLDERS_RX = re.compile(r"\bpublic\b|selling|top[\s\-]*(?:10|ten)\b|other\s+than|total\s*\(a\)", re.I)
# A row's own percentage is the count's, to the print's rounding.
_ROW_TOLERANCE = 0.01
_PROMOTER_GROUP_RX = re.compile(r"promoters?[\s\u2019']*group", re.I)


def _agrees(shares, pct, total):
    return abs(shares * 100.0 / total - pct) <= _PCT_TOLERANCE


def _said_again(page_texts, pct):
    """True when a sentence also gives this percentage of the post-issue capital."""
    rx = re.compile(r"(?<![\d.])" + re.escape("%.2f" % pct) + r"\s*%\s+of\s+(?:the|our)\s+post", re.I)
    return any(rx.search(" ".join((t or "").split())) for _i, t in page_texts)


def _is_part_of_another_table(text, start):
    """True for an "(A+B)" row whose part B is not headed as the promoter group."""
    heads = list(_PART_B_GROUP_RX.finditer(text, 0, start))
    return not heads or bool(_OTHER_HOLDERS_RX.search(text, heads[-1].end(), start))


def _text_row(page_texts, pre_total, post_total):
    """``(shares_pre, pct_pre, shares_post, pct_post, page)`` of the one combined row the document
    itself proves, else None. Proven: both percentages agree with the shares before and after the
    issue, or, when those were not read, a sentence states the same percentage after the issue."""
    found = {}
    for index, text in page_texts:
        if not _PROMOTER_GROUP_RX.search(text or ""):
            continue
        for m in _GROUP_ROW_RX.finditer(text):
            if "+" in m.group(0) and "promoter" not in m.group(0).lower() and _is_part_of_another_table(text, m.start()):
                continue
            pre, post = (int(m.group(k).replace(",", "")) for k in (1, 3))
            pre_pct, post_pct = float(m.group(2)), float(m.group(4))
            if not 0 < post <= pre:
                continue
            if pre_total and post_total:
                proven = _agrees(pre, pre_pct, pre_total) and _agrees(post, post_pct, post_total)
            else:
                proven = _said_again(page_texts, post_pct)
            if proven:
                found.setdefault((pre, pre_pct, post, post_pct), index)
    if len(found) != 1:
        return None
    (row, index), = found.items()
    return row + (index,)


def _pre_row(page_texts, pre_total):
    """``(shares, pct, page)`` of the one combined row whose holding before the issue agrees with the
    count before the issue, else None."""
    found = {}
    for index, text in page_texts:
        if not _PROMOTER_GROUP_RX.search(text or ""):
            continue
        for m in _PRE_ROW_RX.finditer(text):
            if m.group(1) and _is_part_of_another_table(text, m.start()):
                continue
            shares, pct = int(m.group(2).replace(",", "")), float(m.group(3))
            if pre_total and abs(shares * 100.0 / pre_total - pct) <= _ROW_TOLERANCE:
                found.setdefault((shares, pct), index)
    if len(found) != 1:
        return None
    (row, index), = found.items()
    return row + (index,)


# A list of holders that totals part (A), then part (B) under its own promoter group heading.
_PART_TOTAL_RX = re.compile(
    r"^[ \t]*(?:sub[\s\-]*)?total[ \t]*\((a|b)\)[ \t*^#]*[ \t]" + _COUNT + r"[ \t]+" + _PCT, re.I | re.M)
# Part (B)'s heading is a line of its own, so "Non-Promoter Group" or a mention in passing is not one.
_GROUP_HEADING_RX = re.compile(
    r"^[ \t]*(?:\(?b\)?[.)]?[ \t]*)?(?:members[ \t]+of[ \t]+(?:the[ \t]+|our[ \t]+)?)?"
    r"promoters?[\u2019']?[ \t]*group(?:[ \t]*\(b\))?[ \t^*#:]*$", re.I | re.M)
# The public holders must open right after part (B): anything else may be more of the group.
_PUBLIC_OPENS_RX = re.compile(
    r"\s*(?:\(?c\)?[.)]?[ \t]*)?(?:(?:additional[ \t]+)?top[ \t\-]*(?:10|ten)\b|(?:other[ \t]+)?public\b)", re.I)
# One holder's row: its shares, then its percentage.
_MEMBER_ROW_RX = re.compile(r"[ \t](\d[\d,]*)[ \t]+(?:\d{1,3}\.\d{1,2}[ \t]*%|negligible)", re.I)


def _part_totals(page_texts, pre_total):
    """``(shares, pct, page)`` from the two part totals of a holder list, each agreeing with the
    count before the issue, else None. Nothing between them may name other holders."""
    if not pre_total:
        return None
    found = {}
    for index, text in page_texts:
        totals = list(_PART_TOTAL_RX.finditer(text or ""))
        for a, b in zip(totals, totals[1:]):
            between = text[a.end():b.start()]
            heading = _GROUP_HEADING_RX.search(between)
            if (a.group(1).lower(), b.group(1).lower()) != ("a", "b") or _OTHER_HOLDERS_RX.search(between) \
                    or not heading or re.search(r"non[\s\-]*$", between[:heading.start()], re.I):
                continue
            after = text[b.end():]
            if not _PUBLIC_OPENS_RX.match(after[after.find("\n") + 1:] if "\n" in after else ""):
                continue
            parts = [(int(m.group(2).replace(",", "")), float(m.group(3))) for m in (a, b)]
            shares = parts[0][0] + parts[1][0]
            # Part (B)'s own rows must add to its total, so a running total is not taken for it.
            members = sum(int(n.replace(",", "")) for n in _MEMBER_ROW_RX.findall(between[heading.end():]))
            if members != parts[1][0] or shares > pre_total \
                    or not all(abs(n * 100.0 / pre_total - p) <= _ROW_TOLERANCE for n, p in parts):
                continue
            # Two rounded percentages can add up 0.01 out, so the sum must be what the counts give.
            pct = round(parts[0][1] + parts[1][1], 2)
            if pct == round(shares * 100.0 / pre_total, 2):
                found.setdefault((shares, pct), index)
    if len(found) != 1:
        return None
    (row, index), = found.items()
    return row + (index,)


def _sentence(page_texts, pre_shares, post_total, offer):
    """``(pct, page)`` of the one percentage a sentence gives the promoters and their group after the
    issue, kept only inside what the share counts allow: at most nothing sold, at least all of the
    offer for sale sold by them."""
    if pre_shares is None or not post_total or not offer.get("total"):
        return None
    ofs = offer.get("ofs") or 0
    low = (pre_shares - ofs) * 100.0 / post_total - _PCT_TOLERANCE
    high = pre_shares * 100.0 / post_total + _PCT_TOLERANCE
    found = {}
    for index, text in page_texts:
        flat = " ".join((text or "").split())
        for rx in (_SENTENCE_RX, _SENTENCE_LEAD_RX):
            for m in rx.finditer(flat):
                found.setdefault(float(m.group(1)), index)
    if len(found) != 1:
        return None
    (pct, index), = found.items()
    return (pct, index) if low <= pct <= high else None


def _sold_by_promoters(sellers, offer):
    """Shares the promoters and their group sell, or None when the document does not prove it."""
    total, fresh, ofs = (offer.get(k) for k in ("total", "fresh", "ofs"))
    if ofs:
        if not sellers or any(s.get("sharesOffered") is None for s in sellers):
            return None
        # A type cell that reads "Selling Shareholder" alone does not say the holder is outside the promoter group.
        if any(s.get("classStated") is False for s in sellers):
            return None
        # A partial list would leave a promoter's sale out.
        if sum(s["sharesOffered"] for s in sellers) != ofs:
            return None
        return sum(s["sharesOffered"] for s in sellers if s.get("holderType") in _SELLING_HOLDERS)
    return 0 if total and fresh == total and not sellers else None


def _awaits_price(page_texts):
    """The cover prints no price and a promoter group holding table prints a blank beside "post"."""
    cover = " ".join(" ".join((t or "").split()) for _i, t in page_texts[:_COVER_PAGES])
    if not _UNPRICED_RX.search(cover):
        return False
    return any(_PROMOTER_GROUP_RX.search(t or "") and _POST_HOLDING_RX.search(t or "") and _PLACEHOLDER_RX.search(t or "")
               for _i, t in page_texts)


def decide(doc_type, page_texts, holding, facts):
    """``holding`` is shareholding_tables' result or None. ``facts`` carries shares_pre_issue,
    shares_post_issue, offer {total, fresh, ofs} and sellers, each None when not read.

    Returns {"state": "VALUE"|"REFUSED"|"AWAITS"|"MISSED", "post", "pre", "pre_shares", "page", "detail"}.
    """
    row = holding["rows"][0] if holding else {}
    page = holding["page"] if holding else None
    pre_total, post_total = facts.get("shares_pre_issue"), facts.get("shares_post_issue")
    pre_pct, pre_shares = row.get("pctPre"), row.get("sharesPre")
    pct, shares = row.get("pctPost"), row.get("sharesPost")
    if pct is None:
        printed = _text_row(page_texts, pre_total, post_total)
        if printed:
            pre_shares, pre_pct, shares, pct, page = printed

    pre_page = page
    if pre_pct is None:
        total_row = _pre_row(page_texts, pre_total) or _part_totals(page_texts, pre_total)
        if total_row:
            pre_shares, pre_pct, pre_page = total_row

    def answer(state, post=None, detail=""):
        # The count is handed on only when it makes the percentage beside it from the count before the issue.
        proven = pre_shares if pre_shares and pre_total and pre_pct is not None \
            and _agrees(pre_shares, pre_pct, pre_total) else None
        return {"state": state, "post": post, "pre": pre_pct, "pre_shares": proven, "page": page,
                "pre_page": pre_page, "detail": detail}

    if pct is not None:
        if shares and post_total and not _agrees(shares, pct, post_total):
            return answer("REFUSED", pct, "%s: %s%% printed, %d of %d shares is %.2f%%" % (
                DISAGREES, pct, shares, post_total, shares * 100.0 / post_total))
        return answer("VALUE", pct, "printed")
    said = _sentence(page_texts, pre_shares, post_total, facts.get("offer") or {})
    if said:
        pct, page = said
        return answer("VALUE", pct, "printed in a sentence")
    if pre_shares is None:
        return answer("MISSED", detail=NOT_READ)
    if doc_type != "PROSPECTUS" and not post_total:
        if _awaits_price(page_texts):
            return answer("AWAITS", detail=AWAITS_PRICE)
        return answer("MISSED", detail=NOT_READ)
    sold = _sold_by_promoters(facts.get("sellers"), facts.get("offer") or {})
    # The holding before the issue must be on the same share base as the count before the issue.
    if sold is None or not post_total or not pre_total or not _agrees(pre_shares, pre_pct, pre_total):
        return answer("MISSED", detail=INPUTS_NOT_PROVEN)
    worked = round((pre_shares - sold) * 100.0 / post_total, 2)
    if not 0 < worked <= pre_pct + _PCT_TOLERANCE or post_total < pre_total:
        return answer("MISSED", detail=INPUTS_NOT_PROVEN)
    return answer("VALUE", worked, "worked out: (%d - %d) / %d" % (pre_shares, sold, post_total))


# ---- the price band advert's table (SEBI's "aggregate pre and post Offer shareholding") ------------
# Six cells a row: shares and percentage before the issue, after it at the lower end of the price band,
# and after it at the upper end. OCR writes "," as "." inside a count and drops some separators.
_AD_COUNT = r"(\d[\d,. ]*\d)"
_AD_PCT = r"(\d{1,3}\.\d{1,2})\s*%?"
_AD_TOTAL_RX = re.compile(
    r"^[ \t]*(?:sub[\s\-]*)?total[ \t]*\(?[ \t]*(a|b|a(?:[ \t]*\+[ \t]*[b-f])+)[ \t]*\)[ \t*^#]*"
    + (r"[ \t]+" + _AD_COUNT + r"[ \t]+" + _AD_PCT) * 3 + r"[ \t*^#]*$", re.I | re.M)
_AD_LOWER_RX = re.compile(r"lower[\s]+end|floor[\s]+price", re.I)
_AD_UPPER_RX = re.compile(r"upper[\s]+end|cap[\s]+price", re.I)
def _ad_count(text):
    digits = re.sub(r"\D", "", text)
    return int(digits) if digits else 0


def _ad_row(match):
    cells = match.groups()[1:]
    return [(_ad_count(cells[i]), float(cells[i + 1])) for i in (0, 2, 4)]


# An advert either rounds its percentages to two decimals or cuts them there, one way for the whole
# table. The pairs are how far below and above the printed figure (in hundredths) the true one can be.
_AD_CONVENTIONS = ((Fraction(1, 2), Fraction(1, 2)), (Fraction(0), Fraction(1)))


def _ad_column_fits(cells, whole_count, whole_pct, below, above):
    """True when one capital gives every ``(shares, pct)`` of a column its printed figure. A grand
    total printed as 100% is that capital; otherwise the table does not print it."""
    low, high = Fraction(0), None
    for shares, pct in cells:
        printed = round(pct * 100)
        low = max(low, Fraction(shares * 10000) / (printed + above))
        if printed > below:
            most = Fraction(shares * 10000) / (printed - below)
            high = most if high is None else min(high, most)
    if whole_pct == 100.0:
        return low < whole_count and (high is None or whole_count <= high)
    return high is None or low < high


def _ad_proven(rows, whole):
    """Every printed percentage is its own share count over its column's capital, at two decimals.
    No wider margin: an OCR misread of 0.01 would pass through it."""
    return any(all(_ad_column_fits([row[i] for row in rows] + ([] if pct == 100.0 else [(n, pct)]),
                                   n, pct, below, above)
                   for i, (n, pct) in enumerate(whole))
               for below, above in _AD_CONVENTIONS)


def advert_table(page_texts):
    """``{"promoters": [(shares, pct) x3], "group": [...] , "page"}`` off the one page of a price band
    advert that prints the promoters' total (A) and their group's total (B) before the issue, at the
    lower end and at the upper end, else None. Each percentage must be its count over the capital the
    table's grand total row gives for that column."""
    found = []
    for index, text in page_texts:
        text = text or ""
        lower, upper = _AD_LOWER_RX.search(text), _AD_UPPER_RX.search(text)
        if not lower or not upper:
            continue
        totals = {}
        for m in _AD_TOTAL_RX.finditer(text):
            totals.setdefault(re.sub(r"[ \t]", "", m.group(1).lower()), []).append(m)
        grand = [k for k in totals if k.startswith("a+b+")]
        if len(grand) != 1 or any(len(totals.get(k, ())) != 1 for k in ("a", "b", grand[0])):
            continue
        a, b, total = (totals[k][0] for k in ("a", "b", grand[0]))
        heading = _GROUP_HEADING_RX.search(text, a.end(), b.start())
        if not a.start() < b.start() < total.start() or not heading:
            continue
        rows = [_ad_row(a), _ad_row(b)]
        whole = _ad_row(total)
        if any(not 0 < pct <= 100 or not n for n, pct in whole) or whole[0][1] != 100.0:
            continue
        bases = [n * 100.0 / pct for n, pct in whole]
        # The lower price sells more fresh shares, so the capital at the floor is never the smaller one.
        if bases[1] < bases[2] * 0.999 or not _ad_proven(rows, whole):
            continue
        found.append({"promoters": rows[0], "group": rows[1], "whole": whole, "page": index})
    if not found or any(f["promoters"] != found[0]["promoters"] or f["group"] != found[0]["group"] for f in found):
        return None
    return found[0]


def advert_post_proven(table, fresh_floor, fresh_cap):
    """True when every (A) and (B) figure, before and after the issue, is its count over that column's known
    capital. ``_ad_proven`` only asks that some capital fits, so where the grand total is under 100% a figure
    misread by 0.01 passes it. The capital after the issue is the grand total itself when it says 100%, else
    the shares before the issue plus the advert's fresh shares at that end."""
    a, b, whole = table["promoters"], table["group"], table["whole"]
    before = whole[0][0]
    capitals = [before]
    for column, fresh in ((1, fresh_floor), (2, fresh_cap)):
        shares, pct = whole[column]
        if pct != 100.0 and not fresh:
            return False
        capitals.append(shares if pct == 100.0 else before + int(fresh))
    return any(all(_ad_column_fits([a[i], b[i]], capital, 100.0, below, above) for i, capital in enumerate(capitals))
               for below, above in _AD_CONVENTIONS)


def advert_group_pct(table, column):
    """Promoters plus promoter group, as printed: 0 before the issue, 1 at the floor, 2 at the cap."""
    return round(table["promoters"][column][1] + table["group"][column][1], 2)


def advert_total_matches(page_texts, shares, pre_pct, post_pct_cap):
    """True when a "Total (A)" row of the table states the same shares and percentages as one holder's row."""
    for _index, text in page_texts:
        for m in _AD_TOTAL_RX.finditer(text or ""):
            if m.group(1).lower() != "a":
                continue
            row = _ad_row(m)
            if (row[0][0], row[0][1], row[2][1]) == (shares, pre_pct, post_pct_cap):
                return True
    return False

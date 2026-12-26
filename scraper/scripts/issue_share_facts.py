"""Share counts printed by an offer document's "The Issue" table (document reading PR 3a).

The table's labels wrap around its figures in the page text, so a label is not trusted to point at
one figure. Each label offers the figures printed near it, and only a choice that satisfies the
document's own arithmetic (categories add to the net offer, anchor plus net QIB is the QIB portion,
post-issue is pre-issue plus fresh shares) is kept. No unique choice means blank, never a guess.

Takes the extractor's page_texts, [(page index, text)], and returns
{field: {"value", "page", "quote"}} with that same page index; a field the table does not prove is
absent. Pure: no I/O.
"""
import re

_HEADING_RX = re.compile(r"^\s*(?:THE\s+ISSUE|THE\s+OFFER(?:ING)?|ISSUE\s+DETAILS\s+IN\s+BRIEF)\s*$", re.M)
_OUTSTANDING_RX = re.compile(r"outstanding\s+(?:\w+\s+){0,3}?(?:after)\b|outstanding\s*[-–]?\s*post[\s-]*(?:offer|issue)", re.I)
_TABLE_RX = re.compile(r"outstanding\s+(?:[\w-]+\s+){0,3}?(?:prior|before|after)\b|outstanding\s*[-–]?\s*(?:pre|post)[\s-]*(?:offer|issue)", re.I)
_NOTES_RX = re.compile(r"^\s*(?:notes?\s*:|\(1\)\s|1\)\s)", re.I)
# Rupee amounts are not share counts, also when the figure wraps to the next line.
_RUPEES_RX = re.compile(r"(?:₹|`|\bRs\.?)\s*[\d,]+(?:\.\d+)?")
_COUNT_RX = re.compile(r"(?<![\d,.])\d{1,3}(?:,\d{2,3})+(?![\d,]|\.\d)")
_SCAN_PAGES = 160
_SECTION_PAGES = 3
_BEFORE, _AFTER = 3, 6

_LABELS = {
    "fresh": r"fresh\s+(?:issue|offer)",
    "ofs": r"offer\s+for\s+sale",
    "market_maker": r"market\s+makers?\b|reserved\s+for\s+the\s+market",
    "employee": r"employee\s+reservation",
    "qib": r"\bQIB\s+(?:portion|category)|\bqualified\b",
    "anchor": r"anchor\s+investors?",
    "net_qib": r"net\s+QIB",
    "nii": r"non[\s-]*institutional|allocation\s+to\s+non-",
    "bnii": r"two[\s-]*thirds?|2/3",
    "snii": r"one[\s-]*third|1/3",
    "retail": r"retail\s+(?:portion|category)|individual\s+(?:investor(?:['’]s|s['’]|s)?\s+)?portion|"
              r"individual\s+investors?\s+who|^\s*(?:\([a-c]\)|[a-c][.)])\s*individual\s+investor|"
              r"(?:allocation|available)\b.{0,30}individual|retail\s+individual",
}
# A fixed-price issue splits the net offer in two: who applies for the minimum, and everyone else.
_QIB_WORDS_RX = re.compile(r"\bQIBs?\b|qualified\s+institutional", re.I)
_OTHER_HALF_RX = re.compile(r"other\s+than\s+(?:the\s+)?(?:retail\s+)?individual|allocation\s+to\s+other|other\s+investors|"
                            r"more\s+than\s+(?:the\s+)?(?:minimum|2\s*lots|two\s+lots|₹|Rs)|above\s+(?:₹|Rs)|non[\s-]*institutional", re.I)
_SMALL_HALF_RX = re.compile(r"individual|retail|minimum\s+application|up\s+to\s+(?:₹|Rs\.?)\s*2", re.I)
# Words that only the other half says. In the individual half they are a neighbour's wrapped label.
_NOT_SMALL_HALF_RX = re.compile(r"\bother\b|more\s+than|\babove\b|exceed", re.I)
# How a printed row finishes: a full stop, or the rupee amount's unit.
_ROW_END_RX = re.compile(r"(?:\.\)?|\b(?:lakhs?|crores?|millions?))\s*$", re.I)
# A share count the document has not filled in: "[\u25cf] Equity Shares" (the price is not fixed yet).
_UNFILLED_RX = re.compile(r"\[[^\]\w]{0,3}\]\s*[\^*#]?\s*equity\s+shares", re.I)
COUNTS_BLANK_REASON = "category_counts_printed_blank"
# The "Net Offer" / "Net Issue" row, not "Net QIB Portion" or "Net Proceeds".
_NET_OFFER_RX = re.compile(r"^\s*(?:\(?[a-z0-9]{1,2}[.)]\s*)?net\s+(?:offer|issue)\b(?!\s+proceeds)", re.I)
_PRE_RX = re.compile(r"outstanding\s+(?:\w+\s+){0,3}?(?:prior|before)\b|(?:prior\s+to|before)\s+the\s+(?:issue|offer)", re.I)
_POST_RX = re.compile(r"outstanding\s+(?:\w+\s+){0,3}?after\b|after\s+the\s+(?:issue|offer)\b", re.I)
_ROW_START_RX = re.compile(r"^\s*\d[\d,]*\s+equity\s+shares", re.I)
_DISCOUNT_RX = re.compile(
    r"discount\s+of\s+(?:₹|`|Rs\.?)\s*([\d,]+(?:\.\d+)?)\s*(?:/-)?\s*(?:\([^)]*\)\s*)?per\s+equity\s+share"
    r"[^.]{0,80}?eligible\s+employees", re.I)
_DISCOUNT_PAGES = 6
# A fresh issue or offer for sale row whose share count is printed as "[\u25cf]", a bare dot or bullet.
# Whatever follows the blank (a footnote mark, more words), only a rupee unit makes it an amount.
_BLANK_PART_RX = re.compile(
    # "Proceeds from the Fresh Issue [\u25cf]" is a rupee amount and "... a price of [\u25cf]" a price, not a count.
    r"(?<!proceeds from the )(?<!proceeds of the )"
    r"(?:fresh\s+(?:issue|offer)|offer\s+for\s+sale)(?:\(\d{1,2}\)|(?!price\b)[^\u20b9\d]){0,60}?"
    r"(?:\[[^\]\d]{0,4}\]|[\u25cf\u2022]|(?<=\s)\.(?=\s))"
    r"(?![\s*#^]*(?:\(\d{1,2}\)\s*)*(?:million|lakhs?|lacs|crores?))", re.I)
# "Offer for Sale Nil": there is no second part, so no two other figures may be taken for the two.
_NIL_OFS_RX = re.compile(r"offer\s+for\s+sale\s*(?:\(\d\)\s*)?(?:[:\-\u2013\u2014]\s*)?(?:nil\b|not\s+applicable|n\.\s*a\.?|[-\u2013\u2014]\s*$)", re.I | re.M)
_FRESH_WORDS_RX = re.compile(
    r"fresh\s+(?:issue|offer)\s+(?:of\s+)?(?:up\s*to\s+)?(\d{1,3}(?:,\d{2,3})+)(?:\s*\^?\s*equity\s+shares)?", re.I)
_FRESH_PAGES = 12
# The cover naming the whole offer: "initial public offer of up to N equity shares".
_OFFER_WORDS_RX = re.compile(
    r"(?:initial\s+public\s+(?:offer(?:ing)?|issue)|public\s+(?:issue|offer))\s+of\s+(?:up\s*to\s+)?"
    r"(\d{1,3}(?:,\d{2,3})+)\s*[\^*#]?\s*equity\s+shares", re.I)


def _section(page_texts):
    """(lines, counts) of "The Issue" table: lines as (page, text), counts as (value, line index)."""
    for start, (_index, text) in enumerate(page_texts[:_SCAN_PAGES]):
        # A contents or cover page also carries the heading; the table itself states the share counts
        # outstanding before or after the issue.
        nearby = " ".join(" ".join(t or "" for _i, t in page_texts[start:start + 2]).split())
        if not (_HEADING_RX.search(text or "") and _TABLE_RX.search(nearby)):
            continue
        lines, after = [], None
        for index, page in page_texts[start:start + _SECTION_PAGES]:
            for line in (page or "").split("\n"):
                if after is not None and (len(lines) - after > 4 or _NOTES_RX.match(line)):
                    return lines, _counts(lines)
                lines.append((index, line))
                if after is None and _OUTSTANDING_RX.search(line):
                    after = len(lines) - 1
        return lines, _counts(lines)
    return [], []


def _counts(lines):
    blob = _RUPEES_RX.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), "\n".join(t for _p, t in lines))
    out = []
    for index, line in enumerate(blob.split("\n")):
        out += [(int(m.group(0).replace(",", "")), index) for m in _COUNT_RX.finditer(line)]
    return [c for c in out if c[0] >= 1000]


def _label_lines(lines, label):
    rx = re.compile(label, re.I)
    out = []
    for i, (_page, text) in enumerate(lines):
        # A label can wrap over two lines ("Non-" / "Institutional").
        below = lines[i + 1][1] if i + 1 < len(lines) else ""
        if rx.search(text) or (rx.search(text + " " + below) and not rx.search(below)):
            out.append(i)
    return out


def _near(lines, counts, label, before=_BEFORE, after=_AFTER):
    """Indexes (into counts) of the figures printed near any line carrying the label."""
    hits = set()
    for i in _label_lines(lines, label):
        hits.update(k for k, (_v, line) in enumerate(counts) if i - before <= line <= i + after)
    return sorted(hits)


def _label_gap(label_lines, line):
    """Lines between a figure and its nearest label. A label above the figure is nearer than one below."""
    return min((line - i if i <= line else i - line + 0.5 for i in label_lines), default=99)


def _category_solution(lines, counts, solutions):
    """The one (maker, employee, qib, nii, retail) whose figures sit nearest their own labels, or None.
    Label windows overlap, so several orders can add up; a reading in QIB, NII, retail order that says
    something else than the nearest labels do leaves the table blank."""
    if not solutions:
        return None
    labels = [_label_lines(lines, _LABELS[n]) for n in ("qib", "nii", "retail")]
    scores = [sum(_label_gap(l, counts[c[1]][1]) for l, c in zip(labels, s[2:])) for s in solutions]
    best = _unique([s for s, score in zip(solutions, scores) if score == min(scores)])
    ordered = [s for s in solutions if s[2][1] < s[3][1] < s[4][1]]
    if ordered:
        first = _unique(ordered)
        if not best or not first or [v for v, _k in first] != [v for v, _k in best]:
            return None
    return best


def _unique(solutions):
    """The one set of values all solutions agree on, at its earliest position, or None."""
    values = {tuple(v for v, _k in s) for s in solutions}
    return min(solutions, key=lambda s: [k for _v, k in s]) if len(values) == 1 else None


def _printed_blank(lines, counts):
    """The page of the reservation table when its QIB and non-institutional rows both print the placeholder
    where the share count goes and no count, else None. This is the document saying so, not a failed read."""
    with_count = {line for _v, line in counts}
    pages = []
    for name in ("qib", "nii"):
        row = next((i for i in _label_lines(lines, _LABELS[name])
                    if _UNFILLED_RX.search(" ".join(t for _p, t in lines[i:i + 2]))
                    and not with_count & {i, i + 1}), None)
        if row is None:
            return None
        pages.append(lines[row][0])
    return pages[0]


def _two_way(lines, counts, total, total_k, makers, employees):
    """[(field, count index)] for a net offer split into individual and other investors, or None.
    The two figures are consecutive, add to the net offer, and each paragraph names its own half."""
    out = []
    for maker in makers or [(0, -1)]:
        for employee in employees or [(0, -1)]:
            net = total - maker[0] - employee[0]
            for a in range(len(counts) - 1):
                b = a + 1
                if total_k in (a, b) or counts[a][0] + counts[b][0] != net or {a, b} & {maker[1], employee[1]}:
                    continue
                end = next((counts[k][1] for k in range(b + 1, len(counts))), len(lines))
                # A label sits beside its figure or under it, so each half is read from its figure's line on.
                # The first half must have ended: where it has not, the second half's label starts above its
                # figure, and its words would be read as the first half's.
                if not _ROW_END_RX.search(lines[counts[b][1] - 1][1]):
                    continue
                first = " ".join(t for _p, t in lines[counts[a][1]:counts[b][1]])
                second = " ".join(t for _p, t in lines[counts[b][1]:min(end, counts[b][1] + 8)])
                other = [bool(_OTHER_HALF_RX.search(first)), bool(_OTHER_HALF_RX.search(second))]
                small = first if other[1] else second
                if other.count(True) != 1 or not _SMALL_HALF_RX.search(small) or _NOT_SMALL_HALF_RX.search(small):
                    continue
                retail, nii = (a, b) if other[1] else (b, a)
                out.append(((counts[retail][0], retail), (counts[nii][0], nii), maker, employee))
    best = _unique(out)
    if not best:
        return None
    retail, nii, maker, employee = best
    names = ("rsv_retail", "rsv_nii", "market_maker_shares", "rsv_employee")
    return [(name, c[1]) for name, c in zip(names, (retail, nii, maker, employee)) if c[1] >= 0]


def read_issue_share_facts(page_texts):
    found = {}

    def put(name, value, page, quote):
        found[name] = {"value": value, "page": page, "quote": " ".join(quote.split())}

    for number, text in page_texts[:_DISCOUNT_PAGES]:
        flat = " ".join((text or "").split())
        m = _DISCOUNT_RX.search(flat)
        if m:
            amount = float(m.group(1).replace(",", ""))
            put("employee_discount", int(amount) if amount.is_integer() else amount, number, m.group(0))
            break

    lines, counts = _section(page_texts)
    if not counts:
        page = _printed_blank(lines, counts) if lines else None
        if page is not None:
            found["counts_printed_blank"] = {"page": page}
        return found

    def take(name, k):
        value, line = counts[k]
        put(name, value, lines[line][0], lines[line][1])

    def options(name, before=_BEFORE, after=_AFTER):
        return [(counts[k][0], k) for k in _near(lines, counts, _LABELS[name], before, after)]

    # The offer size is taken to be the first figure the table prints, and is kept only if proven
    # below: an offer document can print "[\u25cf]" for it and leave another figure first.
    printed = counts[0][0]
    total, total_k = printed, 0
    proven = False
    text = "\n".join(t for _p, t in lines)
    has_ofs = None if _NIL_OFS_RX.search(text) else re.search(_LABELS["ofs"], text, re.I)
    # With a blank count on either row, two other figures adding to the offer are not these two.
    pairs = [] if _BLANK_PART_RX.search(text) or _NIL_OFS_RX.search(text) else [
        (f, o) for f in options("fresh", 1, 4) for o in options("ofs", 1, 4) if f[1] < o[1]]
    # The two add to the offer the table prints first, or are its first two rows. The earliest
    # such pair: further down, the employee portion and net offer add to the same total.
    parts = next(iter(sorted([(f, o) for f, o in pairs if f[0] + o[0] == total], key=lambda x: (x[0][1], x[1][1]))
                      or [(f, o) for f, o in pairs if (f[1], o[1]) == (0, 1)]), None)
    fresh = ofs = None
    if parts:
        (fresh, fk), (ofs, ok) = parts
        if fresh + ofs != total:
            total, total_k = fresh + ofs, None
        else:
            proven = fk > 0
        take("offer_shares_fresh", fk)
        take("offer_shares_ofs", ok)
    if not parts:
        # One side only: the table repeats the whole offer against its label.
        for side, other, name in (("fresh", has_ofs, "offer_shares_fresh"),
                                  ("ofs", re.search(_LABELS["fresh"], text, re.I), "offer_shares_ofs")):
            again = [k for v, k in options(side, 1, 4) if v == total and k > 0]
            if again and not other:
                take(name, again[0])
    said_whole = any(int(m.group(1).replace(",", "")) == total
                     for _n, page in page_texts[:_FRESH_PAGES]
                     for m in _OFFER_WORDS_RX.finditer(" ".join((page or "").split())))
    proven = proven or said_whole
    if not has_ofs and "offer_shares_fresh" not in found and "offer_shares_ofs" not in found:
        # A fresh-only issue: the document says in words that the fresh issue is the whole offer.
        for number, page in page_texts[:_FRESH_PAGES]:
            said = next((m for m in _FRESH_WORDS_RX.finditer(" ".join((page or "").split()))
                         if int(m.group(1).replace(",", "")) == total), None)
            if said:
                put("offer_shares_fresh", total, number, said.group(0))
                proven = True
                break
    if total_k is not None:
        take("offer_shares_total", total_k)
    elif parts:
        found["offer_shares_total"] = dict(found["offer_shares_fresh"], value=total)

    # Market maker and employee portions come off the offer; the categories must add to what is left.
    def portion(name, low, high):
        opts = [o for o in options(name, 2, 3) if low * total <= o[0] <= high * total and o[1] != total_k]
        return opts

    makers = portion("market_maker", 0.04, 0.11)
    employees = portion("employee", 0.0005, 0.1)
    qibs, niis, retails = options("qib"), options("nii"), options("retail")
    solutions = []
    for maker in makers or [(0, -1)]:
        for employee in employees or [(0, -1)]:
            net = total - maker[0] - employee[0]
            for q in qibs:
                for n in niis:
                    for r in retails:
                        if len({q[1], n[1], r[1]}) == 3 and q[0] + n[0] + r[0] == net:
                            solutions.append((maker, employee, q, n, r))
    best = _category_solution(lines, counts, solutions)
    halves = None if best or _QIB_WORDS_RX.search(text) else _two_way(lines, counts, total, total_k, makers, employees)
    if halves:
        proven = True
        for name, k in halves:
            take(name, k)
    elif best:
        proven = True
        maker, employee, qib, nii, retail = best
        for name, choice in (("market_maker_shares", maker), ("rsv_employee", employee), ("rsv_qib", qib),
                             ("rsv_nii", nii), ("rsv_retail", retail)):
            if choice[1] >= 0:
                take(name, choice[1])
        inside = [(a, b) for a in options("anchor") for b in options("net_qib", 2, 8)
                  if qib[1] < a[1] < b[1] < nii[1] and a[0] + b[0] == qib[0]
                  # Anchor investors get up to 60% of the QIB portion; a mutual fund row is 5%.
                  and 0.2 * qib[0] <= a[0] <= 0.65 * qib[0]]
        split = _unique(inside)
        if split:
            take("rsv_anchor", split[0][1])
            take("rsv_net_qib", split[1][1])
        thirds = _unique([(s, b) for s in options("snii", 1, 8) for b in options("bnii", 1, 8)
                          if nii[1] < s[1] and nii[1] < b[1] and s[1] != b[1]
                          and s[0] + b[0] == nii[0] and abs(b[0] - 2 * s[0]) <= 2])
        if thirds:
            take("rsv_snii", thirds[0][1])
            take("rsv_bnii", thirds[1][1])
    else:
        # No category table (fixed price, or a sum that does not close): the maker portion alone
        # is kept only when the net offer the table prints proves it.
        with_net = _unique([(m, net) for m in makers for net in [(v, k) for k, (v, _l) in enumerate(counts)]
                            if m[1] < net[1] and m[0] + net[0] == total])
        if with_net:
            take("market_maker_shares", with_net[0][1])
            proven = True

    # The net offer the table prints. It stands even where the category counts are blank, and is kept
    # only when it is the offer less the reservations the table prints.
    taken = {m[0] + e[0] for m in (makers or [(0, -1)]) for e in (employees or [(0, -1)])}
    nets = [(v, k) for k, (v, line) in enumerate(counts) if _NET_OFFER_RX.search(lines[line][1]) and total - v in taken]
    if len({v for v, _k in nets}) == 1:
        take("net_offer_shares", nets[0][1])

    def near_label(rx):
        """Counts printed beside the label, or [] when the row prints a blank."""
        joined = [line + " " + (lines[i + 1][1] if i + 1 < len(lines) else "") for i, (_p, line) in enumerate(lines)]
        hit = next((i for i, (_p, line) in enumerate(lines) if rx.search(line)),
                   next((i for i, line in enumerate(joined) if rx.search(line)), None))
        if hit is None:
            return []
        if re.search(r"\[[^\]\d]{0,3}\][\^*#]*\s*(?:Equity|$)", lines[hit][1]):
            return []
        own = {hit}
        # A label that wraps mid-sentence prints its figure on the next line, ahead of "Equity Shares".
        if not any(at == hit for _v, at in counts) and hit + 1 < len(lines) and _ROW_START_RX.match(lines[hit + 1][1]):
            own.add(hit + 1)
        own_rows.update(k for k, (_v, at) in enumerate(counts) if at in own)
        return [(v, k) for k, (v, at) in enumerate(counts) if hit - 1 <= at <= hit + 3]

    own_rows = set()
    pres, posts = near_label(_PRE_RX), near_label(_POST_RX)
    if fresh is None and not has_ofs:
        fresh = total
    if fresh is None and re.search(_LABELS["fresh"], text, re.I) is None and has_ofs:
        fresh = 0
    pair = _unique([(a, b) for a in pres for b in posts
                    if fresh is not None and b[0] == a[0] + fresh and (a[1] < b[1] or fresh == 0)])
    if pair:
        take("shares_pre_issue", pair[0][1])
        take("shares_post_issue", pair[1][1])
    elif not posts:
        # Nothing to check it against: only a figure on the label's own row counts.
        beside = [k for _v, k in pres if k in own_rows]
        if beside:
            take("shares_pre_issue", beside[0])
    # Post less pre is the fresh issue: two more printed figures that agree with the offer size.
    proven = proven or bool(pair and fresh == total and total_k is not None)
    if not proven:
        for name in ("offer_shares_total", "offer_shares_fresh", "offer_shares_ofs", "net_offer_shares"):
            found.pop(name, None)
    if not any(k in found for k in ("rsv_qib", "rsv_nii", "rsv_retail")):
        page = _printed_blank(lines, counts)
        if page is not None:
            found["counts_printed_blank"] = {"page": page}
    return found

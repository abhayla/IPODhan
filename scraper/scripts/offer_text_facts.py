"""The company's own words in an offer document (DRHP / RHP / PROSPECTUS): About, strengths and the
selling shareholders (document reading PR 3b). Pure: pages come in as text and as lines of words.

Every answer is a value with the page and the exact printed words, or nothing. A layout that cannot be
read safely gives a reason and no value: a wrong name or half a list is worse than a gap.

A "line" is {"words": [{"text", "x0", "x1", "bold"}], "top", "bottom"}; see `lines_from_words`.
"""

import re

_LINE_TOLERANCE = 3


def lines_from_words(words):
    """Group pdfplumber words (extra_attrs=["fontname"]) into printed lines, left to right."""
    lines = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        cell = {"text": w["text"], "x0": w["x0"], "x1": w["x1"],
                "bold": bool(re.search(r"bold|black|heavy|[-,]B(?:d)?(?:$|[-,])", w.get("fontname", ""), re.I))}
        if lines and abs(w["top"] - lines[-1]["top"]) <= _LINE_TOLERANCE:
            lines[-1]["words"].append(cell)
            lines[-1]["bottom"] = max(lines[-1]["bottom"], w["bottom"])
        else:
            lines.append({"words": [cell], "top": w["top"], "bottom": w["bottom"]})
    for line in lines:
        line["words"].sort(key=lambda c: c["x0"])
    return lines


def _text(line):
    return " ".join(w["text"] for w in line["words"]).strip()


def _is_bold(line):
    letters = [w for w in line["words"] if re.search(r"[A-Za-z]", w["text"])]
    return bool(letters) and all(w["bold"] for w in letters)


def _is_page_number(text):
    return bool(re.fullmatch(r"[\divxl]{1,4}", text, re.I))


def _join(parts):
    return re.sub(r"\s+", " ", " ".join(p for p in parts if p)).strip()


def _first_sentence(text):
    """Up to the first full stop that ends a sentence (not "Pvt.", "Rs.", "3.5" or an initial)."""
    for m in re.finditer(r"[.!?](?=\s+[A-Z(\"'“]|$)", text):
        before = text[: m.start()]
        last = before.split()[-1] if before.split() else ""
        if re.fullmatch(r"(?:Pvt|Ltd|Co|No|Mr|Mrs|Ms|Dr|Rs|St|Inc|Corp|viz|etc|approx|[A-Z])", last, re.I):
            continue
        return text[: m.end()]
    return None


# --------------------------------------------------------------------------- About

_ABOUT_HEAD_RX = re.compile(
    r"^\W*(?:\(?[a-z0-9]{1,2}[.)]\s*)?(?:"
    r"summary\s+of\s+(?:the\s+|our\s+)?(?:primary\s+)?business(?:\s+of\s+(?:our|the)\s+company)?|"
    r"(?:summary\s+of\s+)?primary\s+business\s+of\s+(?:our|the)\s+company"
    r")\s*:?\s*$", re.I)
_CHAPTER_RX = re.compile(r"^(?:section\s+[ivx]+\W+)?our\s+business(?:\s+overview)?$", re.I)
_OVERVIEW_RX = re.compile(r"^\W*(?:business\s+|company\s+)?overview\W*$", re.I)
# A paragraph on when the company was registered does not say what it does: the next one is taken.
_HISTORY_RX = re.compile(r"^our\s+company\s+was\s+(?:originally\s+)?(?:incorporated|formed)\b", re.I)
_ABOUT_MIN, _ABOUT_MAX = 120, 1500


def read_about(page_texts, lines_for_page):
    """The first paragraph(s) under "Summary of the primary business", or, where the document has no
    such summary, under "Overview" at the start of its "Our Business" chapter."""
    summary = next((p for p, (_i, t) in enumerate(page_texts[:80])
                    if any(_ABOUT_HEAD_RX.match(ln.strip()) for ln in (t or "").split("\n"))), None)
    if summary is not None:
        answer = _about_at(page_texts, summary, lines_for_page, _ABOUT_HEAD_RX)
        if answer:
            return answer
    chapter = next((p for p, (_i, t) in enumerate(page_texts)
                    if any(_CHAPTER_RX.match(ln.strip()) for ln in (t or "").split("\n")[:14])), None)
    if chapter is not None:
        for pos in range(chapter, min(chapter + 4, len(page_texts))):
            if any(_OVERVIEW_RX.match(ln.strip()) for ln in (page_texts[pos][1] or "").split("\n")):
                answer = _about_at(page_texts, pos, lines_for_page, _OVERVIEW_RX)
                if answer:
                    return answer
    return {"value": None, "reason": "business_summary_not_read", "page": None}


def _about_at(page_texts, pos, lines_for_page, head_rx):
    index = page_texts[pos][0]
    lines = lines_for_page(index)
    for n, line in enumerate(lines):
        if not head_rx.match(_text(line)):
            continue
        body = lines[n + 1:]
        page_of = [index] * len(body)
        if pos + 1 < len(page_texts):
            nxt = lines_for_page(page_texts[pos + 1][0])
            body, page_of = body + nxt, page_of + [page_texts[pos + 1][0]] * len(nxt)
        value = _paragraphs(body, page_of, index)
        if value:
            return {"value": value, "page": index, "quote": value}
    return None


def _paragraphs(lines, page_of, first_page):
    kept, previous, previous_page = [], None, first_page
    for line, page in zip(lines, page_of):
        t = _text(line)
        if not t or _is_page_number(t):
            continue
        length = len(_join(kept))
        if _is_bold(line) or re.match(r"^\(?[a-z0-9]{1,2}[.)]\s+[A-Z]|^summary\s+of\b", t, re.I):
            if kept:
                break
            continue
        gap = previous is not None and page == previous_page and (
            line["top"] - previous["bottom"] > 0.6 * (previous["bottom"] - previous["top"]))
        if gap and length >= _ABOUT_MIN and re.search(r"[.)]$", kept[-1]):
            # One paragraph is enough once it says something; a short opener takes the next one too.
            if _HISTORY_RX.match(kept[0]):
                kept = []
            elif length >= 300 or length + 200 > _ABOUT_MAX:
                break
        kept.append(t)
        previous, previous_page = line, page
        if len(_join(kept)) > _ABOUT_MAX:
            break
    value = _join(kept)
    if len(value) > _ABOUT_MAX:
        cut = max((m.end() for m in re.finditer(r"[.](?=\s+[A-Z])", value[:_ABOUT_MAX])), default=0)
        value = value[:cut]
    if _HISTORY_RX.match(value) or len(value) < _ABOUT_MIN or not value.endswith((".", ")")) or "[●]" in value:
        return None
    return value


# --------------------------------------------------------------------------- strengths

_STRENGTH_HEAD_RX = re.compile(
    r"^\W*(?:our\s+|key\s+|our\s+key\s+)?(?:competitive\s+)?strengths?\s*:?\s*$", re.I)
_STRENGTH_END_RX = re.compile(
    r"^\W*(?:our\s+)?(?:key\s+|business\s+|growth\s+)?strateg(?:y|ies)\b|"
    r"^\W*(?:our\s+)?(?:business\s+(?:operations|model|verticals|process|overview)|operations|products?|"
    r"services|history|products\s+and\s+services)\s*:?$|^\W*description\s+of\s+our\b", re.I)
_BULLET_RX = re.compile(r"^(?:[•▪●❖➢✓\-–◦\uf0b7\uf0a7\uf0d8\uf0fc]|o(?=\s)|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)])\s*")
# A bold line that heads a table or a note is not a strength.
_TABLE_LINE_RX = re.compile(r"particulars|^total\b|₹|%|\bfiscal\b|\brevenue\b.*\bamount\b|\bamount\b.*%|^notes?\b|"
                            r"\b(\w{4,})\b.*\b\1\b.*\b\1\b|rating\s+agency|\bspecifications\b|\bended\b|\bname\s+of\b|"
                            r"\b(?:january|february|march|april|june|july|august|september|october|november|december)\s+\d|\bas\s+(?:at|on|of)\b|(?:\d[\d,.]*\s+){2}|^\(|\(\d\)|\bs[r.]?\.?\s*no\b", re.I)
_STRENGTH_PAGES = 20
_STRENGTH_MAX = 500


def read_strengths(page_texts, lines_for_page):
    """Each strength's bold heading with the first sentence printed under it (D61, verbatim)."""
    for pos, (_index, text) in enumerate(page_texts):
        if not any(_is_strength_head(ln.strip()) for ln in (text or "").split("\n")):
            continue
        items = _strength_items(page_texts, pos, lines_for_page)
        if items:
            return {"items": items, "page": items[0]["page"]}
    return {"items": [], "reason": "strengths_not_read", "page": None}


def _is_strength_head(line):
    # A bare "Strengths" in mixed case also heads the lists of peers; only "our", "competitive" or
    # an all-capitals heading opens the company's own section.
    return bool(_STRENGTH_HEAD_RX.match(line)) and (
        line.isupper() or bool(re.search(r"\b(?:our|competitive)\b", line, re.I)))


def _strength_items(page_texts, pos, lines_for_page):
    items, heading, body = [], [], []
    started, heading_page, bulleted, margin = False, None, None, None

    def close():
        sentence = _first_sentence(_join(body))
        title = _join(heading).rstrip(":")
        # Prose must follow a heading (a table head has none). A sentence too long to quote, or full of
        # figures, leaves the heading on its own: the strength is never dropped from the list.
        if len(title.split()) < 3 or not title[0].isupper() or not sentence or not sentence[0].isupper():
            return
        title = title if re.search(r"[.!?]$", title) else title + "."
        value = "%s %s" % (title, sentence)
        if len(value) > _STRENGTH_MAX or len(re.findall(r"\d[\d,.]*", sentence)) > 8:
            value = title
        if len(value) <= _STRENGTH_MAX and "[●]" not in value and all(x["text"] != value for x in items):
            items.append({"text": value, "quote": value, "page": heading_page})

    for index, _t in page_texts[pos: pos + _STRENGTH_PAGES]:
        for line in lines_for_page(index):
            t = _text(line)
            if not t or _is_page_number(t):
                continue
            if not started:
                started = _is_strength_head(t)
                continue
            marker = _BULLET_RX.match(t)
            stripped = t[marker.end():] if marker else t
            words = [w for w in line["words"] if not _BULLET_RX.fullmatch(w["text"])]
            bold = _is_bold({"words": words})
            # The next section's heading ends the list, whether or not the print set it in bold.
            if (items or heading) and stripped.isupper() and _STRENGTH_END_RX.search(stripped):
                bold = True
            if bold and (_STRENGTH_END_RX.search(stripped) or (stripped.isupper() and len(stripped) < 60
                                                             and not _TABLE_LINE_RX.search(stripped))):
                close()
                return items if 2 <= len(items) <= 15 else []
            if bold and _TABLE_LINE_RX.search(stripped):
                continue
            wraps = bold and heading and not body
            # Headings of one list start at one margin; a bold table head is indented or centred.
            if bold and not wraps and margin is not None and abs(line["words"][0]["x0"] - margin) > 12:
                continue
            if bold and bulleted and not marker and not wraps:
                bold = False  # a sub-heading inside a numbered strength
            if bold:
                if body:
                    close()
                    heading, body = [], []
                if not heading:
                    heading_page = index
                    margin = line["words"][0]["x0"] if margin is None else margin
                    if bulleted is None:
                        bulleted = bool(marker)
                heading.append(stripped)
            elif heading:
                body.append(t)
    return []  # the end of the section was not found, so the list may be cut short


# --------------------------------------------------------------------------- selling shareholders

_OFS_HEAD_RX = re.compile(r"details\s+of\s+(?:the\s+)?offer\s+for\s+sale", re.I)
_OFS_NONE_RX = re.compile(r"not\s+applicable|[-–—]\s*n\.?\s*a\.?\b|entire\s+(?:issue|offer)\s+(?:constitutes|is\s+a)\s+fresh", re.I)
_OFS_END_RX = re.compile(r"^(?:[*^#]|as\s+certified|risks?\s+in\s+relation|general\s+risks?)", re.I)
_COUNT_RX = re.compile(r"^(?:up\s*to\s+)?(\d{1,3}(?:,\d{2,3})+|\d+|\[\s*[●•]\s*\])[\^*#]*\s+(?:equity\s+)?shares", re.I)
_AMOUNT_RX = re.compile(r"(?:aggregating|amounting)\s+(?:up\s*)?(?:to\s+)?(?:up\s+to\s+)?(?:₹|rs\.?|inr)?\s*"
                        r"(\d[\d,]*(?:\.\d+)?)[\^*#]*\s*(million|lakhs?|lacs?|crores?)", re.I)
_UNIT_INR = {"million": 1e6, "lakh": 1e5, "lakhs": 1e5, "lac": 1e5, "lacs": 1e5, "crore": 1e7, "crores": 1e7}
_HOLDER_WORD_RX = re.compile(r"^(?:promoter|investor|corporate|individual|other)$", re.I)
_HOLDER_RX = re.compile(r"^((?:promoter\s+group|promoter|investor|corporate|individual|other))\s+selling", re.I)


def read_selling_shareholders(page_texts, lines_for_page):
    """The cover's "Details of the offer for sale" table: every seller, or nothing.

    A cover that lists only the top ten sellers is refused: a partial list reads as the whole."""
    for index, text in page_texts[:3]:
        lines = lines_for_page(index)
        for n, line in enumerate(lines):
            t = _text(line)
            if not _OFS_HEAD_RX.search(t):
                continue
            following = _join([t] + [_text(x) for x in lines[n + 1: n + 3]])
            if _OFS_NONE_RX.search(following[:260]):
                return {"state": "STATED_NONE", "items": [], "reason": "no_offer_for_sale", "page": index}
            if re.search(r"\btop\s+(?:ten|\d+)\b", following[:260], re.I):
                return {"state": "UNREADABLE", "items": [], "reason": "cover_lists_only_top_sellers", "page": index}
            return _seller_table(lines[n + 1:], index)
    return {"state": "NOT_FOUND", "items": [], "reason": "offer_for_sale_table_not_found", "page": None}


def _unreadable(reason, page):
    return {"state": "UNREADABLE", "items": [], "reason": reason, "page": page}


def _column(line, lo, hi):
    return " ".join(w["text"] for w in line["words"] if lo <= w["x0"] < hi).strip()


def _seller_table(lines, page):
    """Columns are found from the print itself: "Up to N Equity Shares" starts the quantity column and
    the holder type word left of it starts the type column. A row runs from its share line to the next."""
    body = []
    for line in lines:
        if _OFS_END_RX.match(_text(line)):
            break
        body.append(line)
    anchors, count_x = [], None
    for n, line in enumerate(body):
        words = line["words"]
        for k, w in enumerate(words):
            if w["x0"] > 120 and _COUNT_RX.match(" ".join(x["text"] for x in words[k:])):
                anchors.append(n)
                count_x = w["x0"] if count_x is None else min(count_x, w["x0"])
                break
    if not anchors:
        return _unreadable("seller_table_has_no_share_rows", page)
    holder_xs = [w["x0"] for n in anchors for w in body[n]["words"]
                 if w["x0"] < count_x and _HOLDER_WORD_RX.match(w["text"])]
    if not holder_xs:
        return _unreadable("seller_table_has_no_type_column", page)
    name_hi, type_hi = min(holder_xs) - 3, count_x - 3
    header = body[: anchors[0]]
    for line in header:
        # A name printed above its share line would be given to the row before it.
        if _HOLDER_RX.match(_column(line, name_hi, type_hi)):
            return _unreadable("seller_rows_are_not_top_aligned", page)
    items = []
    for i, start in enumerate(anchors):
        band = body[start: anchors[i + 1] if i + 1 < len(anchors) else len(body)]
        name = _join(_column(x, 0, name_hi) for x in band)
        kind = _join(_column(x, name_hi, type_hi) for x in band)
        rest = _join(_column(x, type_hi, 10_000) for x in band)
        holder = _HOLDER_RX.match(kind)
        count = _COUNT_RX.match(rest)
        amount = _AMOUNT_RX.search(rest)
        if not holder or not count or len(name) < 3 or len(name) > 200 or re.search(r"\d|selling|shareholder", name, re.I):
            return _unreadable("seller_row_not_read", page)
        shares = None if count.group(1).startswith("[") else int(count.group(1).replace(",", ""))
        rupees = None
        if amount:
            rupees = round(float(amount.group(1).replace(",", "")) * _UNIT_INR[amount.group(2).lower()], 2)
        if shares is None and rupees is None:
            return _unreadable("seller_row_has_no_quantity", page)
        items.append({"name": name, "holderType": holder.group(1).upper().replace(" ", "_"),
                      "sharesOffered": shares, "amountInr": rupees,
                      "quote": _join([name, kind, rest]), "page": page})
    return {"state": "TABLE", "items": items, "page": page}

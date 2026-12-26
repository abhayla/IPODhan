"""The company's own words in an offer document (DRHP / RHP / PROSPECTUS): About, strengths and the
selling shareholders (document reading PR 3b). Pure: pages come in as text and as lines of words.

Every answer is a value with the page and the exact printed words, or nothing. A layout that cannot be
read safely gives a reason and no value: a wrong name or half a list is worse than a gap.

A "line" is {"words": [{"text", "x0", "x1", "bold"}], "top", "bottom"}; see `lines_from_words`.
"""

import re
from collections import Counter

import objects_layouts
import objects_of_offer

_LINE_TOLERANCE = 3


def _spaced(word):
    """A heading word whose letters the print spaced apart still reads ("STRE NGTHS", "BUSI N ESS")."""
    return r"\s?".join(word)


_BUSINESS = _spaced("business")
# Words are split where the font changes, even inside one word. Words of one font that pdfplumber split
# had a printed space between them, however narrow.
_SAME_WORD_GAP = 1.0
# A footnote at the foot of a page is set smaller than the paragraph it interrupts.
_FOOTNOTE_SIZE_GAP = 0.7


# A footnote marker: digits set smaller than their line and raised above it.
_SUPERSCRIPT_SIZE = 0.85
_SUPERSCRIPT_RAISE = 1.5
# "m2" and "ft2" are units, not a marker.
_POWER_UNIT_RX = re.compile(r"(?:^|[^a-z])(?:sq\.?\s*)?(?:m|km|cm|mm|ft)$", re.I)


def _without_footnote_markers(words):
    """Drops superscript footnote numbers from each word. Needs words read with return_chars=True."""
    out = []
    for w in words:
        chars = w.get("chars")
        if not chars:
            out.append(w)
            continue
        # The words printed beside this one give the size and the foot of its line.
        near = [c for o in words if abs(o["top"] - w["top"]) <= _LINE_TOLERANCE
                for c in o.get("chars") or () if c["text"].isalpha()]
        if not near:
            out.append(w)
            continue
        size = max(c["size"] for c in near)
        foot = max(c["bottom"] for c in near if c["size"] == size)
        text = ""
        for c in chars:
            raised = c["size"] <= _SUPERSCRIPT_SIZE * size and c["bottom"] <= foot - _SUPERSCRIPT_RAISE
            if raised and c["text"].isdigit() and not (c["text"] in "23" and _POWER_UNIT_RX.search(text)):
                continue
            text += c["text"]
        if text:
            out.append(dict(w, text=text))
    return out


def lines_from_words(words):
    """Group pdfplumber words (extra_attrs=["fontname"], return_chars=True) into printed lines, left to right."""
    words = _without_footnote_markers(list(words))
    lines = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        cell = {"text": w["text"], "x0": w["x0"], "x1": w["x1"],
                "bold": bool(re.search(r"bold|black|heavy|[-,]B(?:d)?(?:$|[-,])", w.get("fontname", ""), re.I)),
                "italic": bool(re.search(r"italic|oblique", w.get("fontname", ""), re.I)),
                "font": w.get("fontname", ""),
                "size": max((c.get("size", 0) for c in w.get("chars") or ()), default=0)}
        if lines and abs(w["top"] - lines[-1]["top"]) <= _LINE_TOLERANCE:
            lines[-1]["words"].append(cell)
            lines[-1]["bottom"] = max(lines[-1]["bottom"], w["bottom"])
        else:
            lines.append({"words": [cell], "top": w["top"], "bottom": w["bottom"]})
    for line in lines:
        line["words"].sort(key=lambda c: c["x0"])
        line["words"] = _whole_words(line["words"])
    return lines


def _whole_words(words):
    out = []
    for w in words:
        if out and w["font"] != out[-1]["font"] and 0 <= w["x0"] - out[-1]["x1"] < _SAME_WORD_GAP:
            last = out[-1]
            out[-1] = dict(last, text=last["text"] + w["text"], x1=w["x1"], font=w["font"], bold=last["bold"] and w["bold"],
                           italic=last["italic"] and w["italic"], size=max(last["size"], w["size"]))
        else:
            out.append(w)
    return out


def _size(line):
    return max((w.get("size", 0) for w in line["words"]), default=0)


def _is_italic(line):
    return bool(line["words"]) and all(w.get("italic") for w in line["words"])


def _text(line):
    return " ".join(w["text"] for w in line["words"]).strip()


def _is_bold(line):
    letters = [w for w in line["words"] if re.search(r"[A-Za-z]", w["text"])]
    return bool(letters) and all(w["bold"] for w in letters)


def _is_page_number(text):
    return bool(re.fullmatch(r"[\divxl]{1,4}|p\s?age\s*\|?\s*\d{1,4}|\d{1,4}\s*\|\s*p\s?age", text, re.I))


def _join(parts):
    return re.sub(r"\s+", " ", " ".join(p for p in parts if p)).strip()


def _first_sentence(text):
    """Up to the first full stop that ends a sentence (not "Pvt.", "Rs.", "3.5" or an initial)."""
    for m in re.finditer(r"[.!?](?=\s+[A-Z(\"'“]|$)", text):
        before = text[: m.start()]
        last = before.split()[-1] if before.split() else ""
        if re.fullmatch(r"(?:i\.e|e\.g|Pvt|Ltd|Co|No|Mr|Mrs|Ms|Dr|Rs|St|Inc|Corp|viz|etc|approx|[A-Z])", last, re.I):
            continue
        return text[: m.end()]
    return None


# --------------------------------------------------------------------------- About

_ABOUT_HEAD_RX = re.compile(
    r"^\W*(?:\(?[a-z0-9]{1,2}[.)]\s*)?(?:"
    r"summary\s+of\s+(?:the\s+|our\s+)?(?:primary\s+)?business(?:\s+of\s+(?:our|the)\s+company)?|"
    r"(?:summary\s+of\s+)?primary\s+business\s+of\s+(?:our|the)\s+company"
    r")\s*:?\s*$", re.I)
# Inside the business chapter only: elsewhere a bare "Primary Business" may head a group company.
_PRIMARY_RX = re.compile(r"^\W*(?:\(?[a-z0-9]{1,2}[.)]\s*)?(?:our\s+)?primary\s+" + _BUSINESS
                         + r"(?:\s+of\s+(?:our|the)\s+company)?\s*:?\s*$", re.I)
_CHAPTER_RX = re.compile(r"^(?:section\s+[ivx]+\W+)?our\s+" + _BUSINESS + r"(?:\s+overview)?$", re.I)
# Some documents title that chapter "Business Overview".
_OVERVIEW_CHAPTER_RX = re.compile(r"^" + _BUSINESS + r"\s+overview\s*:?$", re.I)
_OVERVIEW_RX = re.compile(r"^\W*(?:(?:" + _BUSINESS + r"|company)\s+)?overview(?:\s+of\s+our\s+" + _BUSINESS + r")?\W*$",
                          re.I)
# How to read the chapter is not about the company.
_DISCLAIMER_RX = re.compile(r"^(?:some\s+of\s+the\s+information|the\s+following\s+(?:information|discussion)|"
                            r"this\s+(?:section|chapter)\b|unless\b|to\s+obtain\s+a\s+complete|you\s+should)", re.I)
# A paragraph on when the company was registered does not say what it does: the next one is taken.
_HISTORY_RX = re.compile(r"^(?:(?:subsequently|thereafter|initially),?\s+)?(?:our|the)\s+company\s+was\s+(?:originally\s+)?"
                         r"(?:incorporated|formed|converted)\b", re.I)
# A holding company's first paragraph names only its own licence: the next one says where the business is.
_HOLDING_RX = re.compile(r"^our\s+company\s+(?:generates|conducts)\b", re.I)
_ABOUT_MIN, _ABOUT_MAX = 120, 1500


def read_about(page_texts, lines_for_page):
    """The first paragraph(s) under "Summary of the primary business", or, where the document has no
    such summary, under "Overview" (or "Primary Business") at the start of its "Our Business" chapter,
    or directly under the chapter's own heading."""
    summary = next((p for p, (_i, t) in enumerate(page_texts[:80])
                    if any(_ABOUT_HEAD_RX.match(ln.strip()) for ln in (t or "").split("\n"))), None)
    if summary is not None:
        answer = _about_at(page_texts, summary, lines_for_page, _ABOUT_HEAD_RX)
        if answer:
            return answer
    for chapter_rx in (_CHAPTER_RX, _OVERVIEW_CHAPTER_RX):
        # "Business Overview" also heads a peer's profile, under the peer's name: it opens the company's
        # own chapter only as the page's first heading.
        chapter = next((p for p, (_i, t) in enumerate(page_texts)
                        if any(chapter_rx.match(ln) for ln in
                               _page_heads(t)[:1 if chapter_rx is _OVERVIEW_CHAPTER_RX else 14])), None)
        if chapter is None:
            continue
        sub_heading = False
        for head_rx in (_OVERVIEW_RX, _PRIMARY_RX):
            for pos in range(chapter, min(chapter + 4, len(page_texts))):
                if any(head_rx.match(ln.strip()) for ln in (page_texts[pos][1] or "").split("\n")):
                    sub_heading = True
                    answer = _about_at(page_texts, pos, lines_for_page, head_rx)
                    if answer:
                        return answer
        # With no sub-heading, the chapter itself opens on the company.
        if not sub_heading:
            answer = _about_at(page_texts, chapter, lines_for_page, chapter_rx, chapter_opening=True)
            if answer:
                return answer
    return {"value": None, "reason": "business_summary_not_read", "page": None}


def _page_heads(text):
    return [t for t in (ln.strip() for ln in (text or "").split("\n")) if t and not _is_page_number(t)]


def _about_at(page_texts, pos, lines_for_page, head_rx, chapter_opening=False):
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
        if chapter_opening:
            body, page_of = _after_disclaimers(body, page_of)
        value = without_closing_reference(_paragraphs(body, page_of, index) or "")
        if value and not _DISCLAIMER_RX.match(value):
            return {"value": value, "page": index, "quote": value}
    return None


# A closing "For further details, see ... page 216" points into the printed document, not at anything on a web page.
# A whole sentence only: it follows a finished one, so a "see" in the middle of a sentence is never cut off it.
_CLOSING_REFERENCE_RX = re.compile(r"(?<=[.!?])\s+(?:For (?:further |more |additional )?(?:details|information)\b[^.]*\.|"
                                   r"(?:Also,? [Ss]ee|Please [Ss]ee|See)\s[^.]*\bon page\s+\d+\.)[\"”']?\s*$")


def without_closing_reference(text):
    return _CLOSING_REFERENCE_RX.sub("", text)


def _after_disclaimers(lines, page_of):
    """Past the italic reading notes a chapter opens with. A bold sub-heading before any prose means
    the chapter opens on a part of the business, not on the company."""
    for n, line in enumerate(lines):
        t = _text(line)
        if not t or _is_page_number(t) or _is_italic(line):
            continue
        if _is_bold(line):
            break
        return lines[n:], page_of[n:]
    return [], []


# An advert read by OCR loses the numeral in "(i)" and runs its listing banner into the last sentence.
_EMPTY_BRACKETS_RX = re.compile(r"\(\s*\)\s*")
# The banner's own words only: a sentence that ends in capitals (ISO 9001, TATA, BHEL) is the company's.
_LISTING_BANNER_RX = re.compile(r"\s+THE\s+EQUITY\s+SHARES\b[A-Z0-9 ,&'’()/.-]*\bLISTED\b[A-Z0-9 ,&'’()/.-]*\.\s*$")


def _without_print_noise(value):
    value = _EMPTY_BRACKETS_RX.sub("", value)
    cut = _LISTING_BANNER_RX.sub("", value)
    if cut == value:
        return value
    return cut if cut.endswith(".") else cut.rstrip(";:,") + "."


def _paragraphs(lines, page_of, first_page):
    kept, previous, previous_page, body_size = [], None, first_page, 0
    for line, page in zip(lines, page_of):
        t = _text(line)
        if not t or _is_page_number(t):
            continue
        length = len(_join(kept))
        if _is_bold(line) or re.match(r"^\(?[a-z0-9]{1,2}[.)]\s+[A-Z]|^summary\s+of\b", t, re.I):
            if kept:
                break
            continue
        if body_size and _size(line) and body_size - _size(line) >= _FOOTNOTE_SIZE_GAP:
            continue
        gap = previous is not None and page == previous_page and (
            line["top"] - previous["bottom"] > 0.6 * (previous["bottom"] - previous["top"]))
        if gap and length >= _ABOUT_MIN and re.search(r"[.)]$", kept[-1]):
            # One paragraph is enough once it says something; a short opener takes the next one too.
            if _HISTORY_RX.match(kept[0]):
                kept = []
            elif (length >= 500 and not _HOLDING_RX.match(t)) or length + 200 > _ABOUT_MAX:
                break
        kept.append(t)
        previous, previous_page = line, page
        body_size = body_size or _size(line)
        if len(_join(kept)) > _ABOUT_MAX:
            break
    # A pointer to another chapter is not about the company.
    value = _without_print_noise(re.sub(r"\s*For\s+(?:further\s+)?details,.*$", "", _join(kept)))
    if len(value) > _ABOUT_MAX:
        cut = max((m.end() for m in re.finditer(r"[.](?=\s+[A-Z])", value[:_ABOUT_MAX])), default=0)
        value = value[:cut]
    elif value.endswith(":"):
        # A last sentence that leads in to a table is left out.
        value = value[:max((m.end() for m in re.finditer(r"[.](?=\s+[A-Z])", value)), default=0)]
    if _HISTORY_RX.match(value) or len(value) < _ABOUT_MIN or not value.endswith((".", ")")) or "[●]" in value:
        return None
    return value


# --------------------------------------------------------------------------- strengths

# The filings also misspell "competitive" ("COMPETITVE").
_STRENGTH_HEAD_RX = re.compile(
    r"^\W*(?:our\s+|key\s+|our\s+key\s+|business\s+)?(?:" + _spaced("compet") + r"\s?(?:[a-z]\s?){2,7}\s+)?"
    + _spaced("strength") + r"\s?s?(?:\s+of\s+(?:our|the)\s+company)?\s*:?\s*$", re.I)
_STRENGTH_END_RX = re.compile(
    r"^\W*(?:our\s+)?(?:(?:key|business|growth)\s+)*strat(?:e|er)g(?:y|ies)\b|"
    r"^\W*(?:our\s+)?(?:business\s+(?:operations|model|verticals|process|overview)|operations|products?|"
    r"services|history|products\s+and\s+services|future\s+plans?)\s*:?$|^\W*description\s+of\s+our\b", re.I)
_BULLET_RX = re.compile(r"^(?:[•▪●❖➢✓\-–◦\uf0a0\uf0b7\uf0a7\uf0d8\uf0fc]|o(?=\s)|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)]|"
                        r"[A-H][.)](?=\s|$))\s*")
# "We consider our strengths to be the following:" introduces the list; it is not an item of it.
_LEAD_IN_RX = re.compile(r"\bfollowing\b[^.]*:$", re.I)
# Wrapped lines of one heading start near each other; a diagram's labels are scattered.
_WRAP_REACH = 60
# A bold line that heads a table or a note is not a strength.
# The column heads of a chart or table ("H1 H1 FY24 FY25 FY26").
_PERIOD_ROW_RX = re.compile(r"(?:\b(?:H|Q|FY)\d{1,2}\b\s+){3,}", re.I)
_TABLE_LINE_RX = re.compile(r"(?:\b(?:H|Q|FY)\d{1,2}\b\s+){3,}|(?:million|lakhs?|crores?)\)\s+(?:million|lakhs?|crores?)\)|%\s+of\s+%\s+of|"
                            r"particulars|^total\b|\brevenue\b.*\bamount\b|\bamount\b.*%|^notes?\b|bifurcation|"
                            r"sub-products|product\s+category|\bmonths\s+period\b|"
                            r"\b(\w{4,})\b\s+(?:\S+\s+)?\1\b\s+(?:\S+\s+)?\1\b|rating\s+agency|\bspecifications\b|\bended\b|\bname\s+of\b|"
                            r"\b(?:january|february|march|april|june|july|august|september|october|november|december)\s+\d|"
                            r"\bas\s+(?:at|on|of)\b|(?:\d[\d,.]*\s+){2}|^\(|\(\d\)|\bs[r.]?\.?\s*no\b", re.I)
# Figures also appear in real headings ("profit of Rs. 759 million in Fiscal 2026"): these mark a table only
# when the line is set off the headings' own left margin.
_FIGURE_RX = re.compile(r"₹|%|\bfiscal\b", re.I)
_MARGIN_SLACK = 1.5
# A heading that describes how the business runs, printed under the strengths heading.
_PROCESS_HEAD_RX = re.compile(r"^(?:(?:tender|business|manufacturing)\s+)?process(?:es)?\b", re.I)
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
    for pos, (_index, text) in enumerate(page_texts):
        heads = [ln.strip() for ln in (text or "").split("\n")]
        if not any(_is_strength_head(h) or _INLINE_HEAD_RX.match(h) for h in heads):
            continue
        items = _inline_items(page_texts, pos, lines_for_page)
        if items:
            return {"items": items, "page": items[0]["page"]}
    for pos, (_index, text) in enumerate(page_texts):
        if not any(_is_strength_head(ln.strip()) for ln in (text or "").split("\n")):
            continue
        items = _summarised_items(page_texts, pos, lines_for_page)
        if items:
            return {"items": items, "page": items[0]["page"]}
    return {"items": [], "reason": "strengths_not_read", "page": None}


def _inline_items(page_texts, pos, lines_for_page):
    """A list whose items open with a "Title:" (bold, or numbered) and run on in the same line. It is read only when
    it closes on the next section's heading, with no other bold heading and no number missing."""
    items, open_item, numbers = [], None, []
    started, swot_or_ours = False, False

    def close():
        title, body, page = open_item
        sentence = _first_sentence(_join(body))
        if not sentence:
            return False
        value = "%s. %s" % (title, sentence)
        if len(value) > _STRENGTH_MAX or len(re.findall(r"\d[\d,.]*", sentence)) > 8:
            value = title + "."
        if "[●]" in value:
            return False
        items.append({"text": value, "quote": value, "page": page})
        return True

    for index, _t in page_texts[pos: pos + _STRENGTH_PAGES]:
        for line in lines_for_page(index):
            t = _text(line)
            if not t or _is_page_number(t) or _FOOTER_RX.search(t):
                continue
            whole = _is_bold(line)
            if not started:
                # A bare "Strengths:" also heads peer profiles: it needs a SWOT or "our strength" heading above.
                started = _is_strength_head(t) or bool(swot_or_ours and _INLINE_HEAD_RX.match(t))
                swot_or_ours = swot_or_ours or bool(whole and re.search(r"\bswot\b|\bour\s+strength", t, re.I))
                continue
            lead = []
            for word in line["words"]:
                if not word["bold"]:
                    break
                lead.append(word["text"])
            lead = " ".join(lead)
            plain = None if lead else re.match(r"\d{1,2}[.)]\s*[A-Z][^:.]{4,100}:(?=\s)", t)
            if plain:
                lead = plain.group()  # a numbered title the print did not set in bold
            if lead.endswith(":") and not whole:
                number = re.match(r"(\d{1,2})[.)]\s*", lead)
                if open_item and not close():
                    return []
                numbers.append(int(number.group(1)) if number else None)
                title = lead[number.end() if number else 0:].rstrip(" :")
                if not title[:1].isupper() or not 2 <= len(title.split()) <= 14:
                    return []
                open_item = (title, [t[len(lead):].strip()], index)
                continue
            if whole:
                if not (open_item and _INLINE_END_RX.search(t)) or not close():
                    return []
                whole_list = all(n is None for n in numbers) or numbers == list(range(1, len(numbers) + 1))
                return items if whole_list and 2 <= len(items) <= 15 else []
            if not open_item:
                if t.endswith(":"):
                    continue  # the lead-in above the first item
                return []
            # A line that opens with bold words or an item number and was not read as an item may be
            # the next strength in another form: the list cannot be known to be whole.
            if lead or re.match(r"\d{1,2}[.)](?!\d)", t):
                return []
            open_item[1].append(t)
    return []


def _marker_kind(text):
    marker = _BULLET_RX.match(text)
    return re.sub(r"\d+|[a-z]+", "#", marker.group().strip()) if marker else None


def _list_closes(lines, kind):
    """True when the next section's heading comes before any further title bulleted the same way. A table row
    lettered "A." under the last strength is not one."""
    for _index, line in lines:
        if not _is_bold(line):
            continue
        t = _text(line)
        if _INLINE_END_RX.search(t):
            return True
        if _marker_kind(t) == kind:
            return False
    return False


def _summarised_items(page_texts, pos, lines_for_page):
    """A list printed twice: its titles alone under the strengths heading, then each as a bulleted title with its
    text (Monomark). Read only when the two lists agree title for title, which proves that none is missing."""
    lines = []
    for index, _t in page_texts[pos: pos + _STRENGTH_PAGES]:
        lines.extend((index, line) for line in lines_for_page(index)
                     if _text(line) and not _is_page_number(_text(line)))
    start = next((n for n, (_i, line) in enumerate(lines) if _is_strength_head(_text(line))), None)
    if start is None:
        return []
    summary = []
    for _index, line in lines[start + 1:]:
        if not _is_bold(line) or _BULLET_RX.match(_text(line)):
            break
        summary.append(_letters(_text(line)))
    first = start + 1 + len(summary)
    # The titles must run straight into the first bulleted title, or the summary may have lost one.
    if not 3 <= len(summary) <= 15 or first >= len(lines) or not _BULLET_RX.match(_text(lines[first][1])):
        return []
    items = []
    for n, (index, line) in enumerate(lines[first:], first):
        t = _text(line)
        marker = _BULLET_RX.match(t)
        if not (marker and _is_bold(line)):
            continue
        title = t[marker.end():].rstrip(" :")
        if len(items) == len(summary) or _letters(title) != summary[len(items)]:
            return []
        body = []
        for _i, following in lines[n + 1:]:
            if _is_bold(following):
                break
            body.append(_text(following))
        sentence = _first_sentence(_join(body))
        value = "%s. %s" % (title, sentence) if sentence else title + "."
        if len(value) > _STRENGTH_MAX or len(re.findall(r"\d[\d,.]*", sentence or "")) > 8:
            value = title + "."
        items.append({"text": value, "quote": value, "page": index})
        if len(items) == len(summary):
            return items if _list_closes(lines[n + 1:], _marker_kind(t)) else []
    return []


def _letters(text):
    """A line's words without their spacing: a tightly set summary line loses the spaces between words."""
    return re.sub(r"\s", "", text).rstrip(":").lower()


_INLINE_HEAD_RX = re.compile(r"^strengths\s*:$", re.I)
_INLINE_END_RX = re.compile(r"^(?:our\s+)?(?:(?:business\s+)?strateg(?:y|ies)|future\s+plans?|weak[a-z]*ness(?:es)?|"
                            r"opportunities)\W*$", re.I)
_FOOTER_RX = re.compile(r"\bpage\s+\d+\s+of\s+\d+\s*$", re.I)


def _is_strength_head(line):
    # A bare "Strengths" in mixed case also heads the lists of peers; only "our", "competitive" or
    # an all-capitals heading opens the company's own section.
    return bool(_STRENGTH_HEAD_RX.match(line)) and (
        line.isupper() or bool(re.search(r"\b(?:our|compet[a-z]*)\b", line, re.I)))


def _strength_items(page_texts, pos, lines_for_page):
    items, heading, body = [], [], []
    italic = []  # for each body line: whether it is set all in italics
    mixed = []  # headings that are not strengths: the whole list is then not the company's
    started, heading_page, bulleted, margin = False, None, None, None
    list_symbol = False  # the list's items open with a bullet, not a number or letter
    listed = False  # the open heading carries the list's own number or bullet
    number_left = None  # where the list's numbers start
    dropped = []  # where the headings dropped as labels started
    returned = False  # the open heading stands where a dropped line stood
    heading_left = 0  # where the open heading's first line starts
    list_mark = None  # the kind of number or bullet the list's headings carry
    skipped = []  # numbered or bulleted bold lines dropped as table furniture: (kind, ordered, left)

    def whole():
        # A dropped line marked like the list's own headings is one of its strengths: the list is short.
        lost = any(kind == list_mark and (ordered or (margin is not None and abs(left - margin) <= _MARGIN_SLACK))
                   for kind, ordered, left in skipped)
        return 2 <= len(items) <= 15 and not mixed and not lost

    def close():
        nonlocal returned
        # An italic line with no full stop between the heading and upright prose is a sub-heading.
        first = 1 if (len(body) > 1 and italic[0] and not italic[1] and not re.search(r"[.!?,;]$", body[0])
                      and body[1][:1].isupper()) else 0
        sentence = _first_sentence(_join(body[first:]))
        title = _join(heading).rstrip(":")
        if _PROCESS_HEAD_RX.match(title) or (returned and body):
            mixed.append(title)
        returned = False
        # Prose must follow a heading (a table head has none). A sentence too long to quote, or full of
        # figures, leaves the heading on its own: the strength is never dropped from the list.
        prose = bool(sentence) and (sentence[0].isupper() or bool(_BULLET_RX.match(sentence)))
        # A list cut short is a wrong list: when an item of it cannot be quoted, none of it is.
        if (len(title.split()) < 3 and not listed) or not title[:1].isupper() or not prose:
            if heading and (listed or (prose and len(title.split()) < 3)):
                mixed.append(title)
            return
        title = title if re.search(r"[.!?]$", title) else title + "."
        value = "%s %s" % (title, sentence)
        # A body that opens with its own bullet is a list of sub-points: the heading stands alone.
        if _BULLET_RX.match(sentence):
            value = title
        if len(value) > _STRENGTH_MAX or len(re.findall(r"\d[\d,.]*", sentence)) > 8:
            value = title
        if len(value) > _STRENGTH_MAX or "[●]" in value:
            mixed.append(title)
        elif all(x["text"] != value for x in items):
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
            # Where the words start, not the number before them: "5." and "10." are set at different places.
            left = (words or line["words"])[0]["x0"]
            numbered = bool(marker and re.search(r"\d", marker.group()))
            ordered = numbered or bool(marker and re.search(r"[A-Za-z][.)]", marker.group()))
            symbol = bool(marker) and not re.search(r"[A-Za-z0-9]", marker.group())
            # Numbers are right-aligned ("5." against "10.") and letters differ in width, so a numbered or
            # lettered list is held by its numbers or letters.
            off_margin = margin is None or (abs(left - margin) > _MARGIN_SLACK and not (bulleted and ordered))
            # The next section's heading ends the list, whether or not the print set it in bold.
            if (items or heading) and stripped.isupper() and _STRENGTH_END_RX.search(stripped):
                bold = True
            if bold and not marker and not items and not heading and _LEAD_IN_RX.search(stripped):
                continue
            # A wrapped heading line starts in small letters ("... efficiencies in our / operations"): not a new section.
            if bold and ((stripped[:1].isupper() and _STRENGTH_END_RX.search(stripped)) or (stripped.isupper() and len(stripped) < 60
                                                             and len(re.findall(r"[A-Z]{2,}", stripped)) >= 2
                                                             and not off_margin and not _TABLE_LINE_RX.search(stripped)
                                                             and not _FIGURE_RX.search(stripped))):
                close()
                return items if whole() else []
            if bold and _TABLE_LINE_RX.search(stripped):
                if heading and not body and _PERIOD_ROW_RX.search(stripped):
                    heading = []  # it was the chart's title, not a strength
                elif marker:
                    skipped.append((_marker_kind(t.lower()), ordered, left))
                continue
            if bold and off_margin and _FIGURE_RX.search(stripped) and not (heading and not body):
                if marker:
                    skipped.append((_marker_kind(t.lower()), ordered, left))
                continue
            wraps = bold and heading and not body
            if wraps and not marker and abs(left - heading_left) > _WRAP_REACH:
                if listed:
                    continue  # the held heading is a numbered item: the far line is a chart's label
                if items:
                    mixed.append(_join(heading))  # which of the two is the strength cannot be told
                # Not the same heading: what was held is a chart's or diagram's label.
                dropped.append(heading_left)
                # A line back where a dropped one stood may be a second label: if prose follows it, the
                # dropped line may have been the strength.
                returned = not items and any(abs(left - x) <= _MARGIN_SLACK for x in dropped)
                heading, wraps = [], False
                if not items:
                    margin, bulleted, number_left = None, None, None
                off_margin = margin is None or abs(left - margin) > _MARGIN_SLACK
            # A bulleted heading inside a lettered or numbered list may be an item the print did not
            # letter: the list cannot be known to be whole. A named person under a strength is not one.
            if bold and bulleted and symbol and not list_symbol and not re.search(r"\s[-–]\s", stripped):
                mixed.append(stripped)
            # Headings of one list start at one margin; a bold table head is indented or centred.
            if bold and not wraps and margin is not None and off_margin:
                # An unnumbered heading set where the list's numbers are is an item the print did not
                # number: the list cannot be read whole.
                if body and not numbered and number_left is not None and abs(left - number_left) <= _MARGIN_SLACK \
                        and stripped[:1].isupper() and not _TABLE_LINE_RX.search(stripped):
                    mixed.append(stripped)
                continue
            if bold and bulleted and ((symbol and not list_symbol) or (not marker and not wraps)):
                bold = False  # a sub-heading or a bulleted line inside a numbered or lettered strength
            if bold:
                if body:
                    close()
                    heading, body, italic = [], [], []
                if not heading:
                    heading_page = index
                    margin = left if margin is None else margin
                    if bulleted is None:
                        bulleted = bool(marker)
                        number_left = line["words"][0]["x0"] if numbered else None
                        list_symbol = symbol
                        list_mark = _marker_kind(t.lower()) if marker else None
                    listed = bool(marker)
                    heading_left = left
                heading.append(stripped)
            elif heading:
                body.append(t)
                italic.append(_is_italic(line))
    return []  # the end of the section was not found, so the list may be cut short


# --------------------------------------------------------------------------- selling shareholders

_OFS_HEAD_RX = re.compile(r"details\s+of\s+(?:the\s+)?(?:(?:promoter|investor|corporate)\s+)?(?:selling\s+shareholders?,?\s+(?:and\s+)?)?(?:offer|issue)\s+for\s+sale|"
                          r"details\s+of\s+(?:the\s+)?ofs\b", re.I)
_OFS_NONE_RX = re.compile(r"not\s+applicable|[-–—:]\s*(?:n\.?\s*a\.?|nil)\b|entire\s+(?:issue|offer)\s+(?:constitutes|is\s+a)\s+fresh", re.I)
_OFS_END_RX = re.compile(r"^(?:[*^#]|\(\d?\)\s*(?:as\b|\w+\s+certified)|as\s+certifi|risks?\s+in\s+relation|general\s+risks?)", re.I)
# A narrow count column wraps "Equity / Shares", leaving "Equity" as the line's last word before the cost column.
_COUNT_RX = re.compile(r"^(?:up\s*to\s+)?(\d{1,3}(?:,\d{2,3})+|\d+|\[\s*[●•]\s*\])[\^*#]*\s*"
                       r"(?:(?:equity\s+)?shares|equity(?=(?:\s+(?:\d[\d.]*|negligible))?\s*$))", re.I)
_AMOUNT_RX = re.compile(r"(?:aggregating|amounting)\s+(?:up\s*)?(?:to\s+)?(?:up\s+to\s+)?(?:₹|rs\.?|inr)?\s*"
                        r"(\d[\d,]*(?:\.\d+)?)[\^*#]*\s*(million|lakhs?|lacs?|crores?)", re.I)
_UNIT_INR = {"million": 1e6, "lakh": 1e5, "lakhs": 1e5, "lac": 1e5, "lacs": 1e5, "crore": 1e7, "crores": 1e7}
_HOLDER_WORD_RX = re.compile(r"^(?:promoter|investor|corporate|individual|other)$", re.I)
_HOLDER_RX = re.compile(r"^((?:promoter\s+group|promoter|investor|corporate|individual|other))\s+selling", re.I)


_OVERLEAF_LINES = 8
# A type cell that names no class of holder ("Selling Shareholder" alone, as printed for a family trust or relative).
_PLAIN_HOLDER_RX = re.compile(r"^selling\s+share\s*holder", re.I)
_PARTIAL_LIST_RX = re.compile(r"top\s+(?:ten|10)\s+selling|complete\s+list\s+of\s+(?:the\s+)?selling", re.I)
_NAME_MARK_RX = re.compile(r"\s*[*^#&@$]+$")
_PUBLIC_TABLE_RX = re.compile(r"details\s+of\s+(?:the\s+)?(?:issue|offer)\s+to\s+(?:the\s+)?public", re.I)
_SELLER_NAMED_RX = re.compile(r"selling\s+share\s*holder|offer\s+for\s+sale\s+(?:of|by)\b|and\s+(?:an\s+)?offer\s+for\s+sale", re.I)


def _fresh_issue_only(page_texts):
    """The cover's "details of the issue to the public" table has an empty offer for sale, and neither cover
    page names a seller anywhere. Both are needed: this answer removes a stored seller list."""
    cover = re.sub(r"\s+", " ", " ".join(t or "" for _i, t in page_texts[:2]))
    table = _PUBLIC_TABLE_RX.search(cover)
    return bool(table and not _SELLER_NAMED_RX.search(cover)
                and re.search(r"not\s+applicable", cover[table.end():table.end() + 700], re.I))


def read_selling_shareholders(page_texts, lines_for_page):
    """The cover's "Details of the offer for sale" table: every seller, or nothing.

    A cover that lists only the top ten sellers is refused: a partial list reads as the whole. The full list an
    annexure prints is then read instead, when its own totals prove that no seller is missing."""
    cover = _cover_sellers(page_texts, lines_for_page)
    if cover["state"] == "UNREADABLE" and cover["reason"] in ("cover_lists_only_top_sellers",
                                                           "seller_table_continues_on_next_page"):
        return _annexure_sellers(page_texts) or cover
    return cover


def _cover_sellers(page_texts, lines_for_page):
    for index, text in page_texts[:3]:
        lines = lines_for_page(index)
        for n, line in enumerate(lines):
            t = _text(line)
            if not _OFS_HEAD_RX.search(t):
                continue
            following = _join([t] + [_text(x) for x in lines[n + 1: n + 3]])
            # A share count beside the heading means a row "... - Nil" (a cost), not an empty offer for sale.
            if _OFS_NONE_RX.search(following[:260]) and not re.search(r"\d[\d,]{3,}\s+equity\s+shares", following[:260], re.I):
                return {"state": "STATED_NONE", "items": [], "reason": "no_offer_for_sale", "page": index}
            if re.search(r"\btop\s+(?:ten|\d+)\b", following[:260], re.I):
                return {"state": "UNREADABLE", "items": [], "reason": "cover_lists_only_top_sellers", "page": index}
            # A column headed "top ten selling shareholders" or a footnote to the full list: partial.
            if _PARTIAL_LIST_RX.search(_join(_text(x) for x in lines[n + 1:])):
                return _unreadable("cover_lists_only_top_sellers", index)
            table = _seller_table(lines[n + 1:], index)
            ended = any(_OFS_END_RX.match(_text(x)) for x in lines[n + 1:])
            if table["state"] == "TABLE" and not ended and _continues_overleaf(page_texts, index, lines_for_page):
                return (_joined_overleaf(page_texts, index, lines[n + 1:], lines, lines_for_page)
                        or _unreadable("seller_table_continues_on_next_page", index))
            return table
    if _fresh_issue_only(page_texts):
        return {"state": "STATED_NONE", "items": [], "reason": "no_offer_for_sale", "page": page_texts[0][0]}
    return {"state": "NOT_FOUND", "items": [], "reason": "offer_for_sale_table_not_found", "page": None}


# The count is taken whatever follows it (a footnote mark, "fully paid-up"), so the whole is never skipped
# and one seller's figure taken for it.
# Only the words a total's own sentence uses may sit between: a table header also reads "Offer for Sale ... Up to N".
_STATED_SHARES_RX = re.compile(r"offer\s+for\s+sale(?:\s*\([^)]{0,30}\))?(?:\s+by\s+(?:the\s+)?(?:[a-z-]+\s+){0,3}?shareholders?)?"
                               r"\s+(?:of|aggregating)\s+(?:up\s*to\s+)?(\d[\d,]{3,})(?![\d,]|\.\d)"
                               r"(?!\s*[\^*#]*\s*(?:million|lakhs?|lacs|crores?))", re.I)
_STATED_AMOUNT_RX = re.compile(r"offer\s+for\s+sale\b[^.]{0,160}?aggregating\s+(?:up\s*to\s+|to\s+)?(?:₹|rs\.?|`)\s*"
                               r"(\d[\d,]*(?:\.\d+)?)\s*[\^*#]*\s*(?:\(\d\)\s*)?(million|lakhs?|crores?)", re.I)
# A total printed as dots leaves only the sellers' own figures, none of which is the whole.
_STATED_BLANK_RX = {
    "shares": re.compile(r"offer\s+for\s+sale[^₹\d.]{0,40}?(?:\[\s*[●•.*]?\s*\]|[●•])[^₹\d.]{0,25}?equity\s+shares", re.I),
    "amount_rupees": re.compile(r"offer\s+for\s+sale\b[^.]{0,160}?aggregating\s+(?:up\s*to\s+|to\s+)?(?:₹|rs\.?|`)\s*\[", re.I),
}
_RUPEES_PER = {"million": 10 ** 6, "lakh": 10 ** 5, "lakhs": 10 ** 5, "crore": 10 ** 7, "crores": 10 ** 7}
_COVER_PAGES = 3


def read_stated_offer_for_sale(page_texts):
    """The whole offer for sale as a sentence states it, in shares and in rupees.

    Every seller has a smaller sentence of the same shape, so only the largest figure is the total,
    and only when the cover prints it: otherwise one seller's own figure could pass for the whole."""
    found = {"shares": {}, "amount_rupees": {}}
    for index, text in page_texts:
        flat = " ".join(text.split())
        for m in _STATED_SHARES_RX.finditer(flat):
            found["shares"].setdefault(int(m.group(1).replace(",", "")), index)
        for m in _STATED_AMOUNT_RX.finditer(flat):
            rupees = round(float(m.group(1).replace(",", "")) * _RUPEES_PER[m.group(2).lower()])
            found["amount_rupees"].setdefault(rupees, index)
    cover = {index for index, _ in page_texts[:_COVER_PAGES]}
    out = {}
    for key, values in found.items():
        top = max(values, default=None)
        blank = any(_STATED_BLANK_RX[key].search(" ".join((t or "").split())) for _, t in page_texts[:_COVER_PAGES])
        out[key] = {"value": top, "page": values[top]} if top is not None and values[top] in cover and not blank else None
    return out


def _continues_overleaf(page_texts, index, lines_for_page):
    """True when the page after the cover's table opens with another share row: the list is then not whole."""
    following = next((i for i, _t in page_texts if i == index + 1), None)
    if following is None:
        return False
    for line in lines_for_page(following)[:_OVERLEAF_LINES]:
        words = line["words"]
        for k, w in enumerate(words):
            if w["x0"] > 120 and _COUNT_RX.match(" ".join(x["text"] for x in words[k:])):
                return True
    return False


def _joined_overleaf(page_texts, index, body, cover_lines, lines_for_page):
    """The cover's table carried on to the next page. Published only when it closes there on the table's own
    footnotes and the sellers' shares add to a total the cover pages print."""
    header = {_text(x) for x in cover_lines}  # the page's running header is printed again overleaf
    rest = list(lines_for_page(index + 1))
    while rest and (_text(rest[0]) in header or _is_page_number(_text(rest[0]))):
        rest.pop(0)
    if not any(_OFS_END_RX.match(_text(x)) for x in rest):
        return None
    if _PARTIAL_LIST_RX.search(_join(_text(x) for x in rest)):
        return _unreadable("cover_lists_only_top_sellers", index)
    table = _seller_table(list(body) + rest, index)
    if table["state"] != "TABLE":
        return None
    shares = [row["sharesOffered"] for row in table["items"]]
    if None in shares:
        return None
    # A sentence states the whole offer for sale, or the cover's offer table prints it on its own.
    cover = " ".join(t or "" for _i, t in page_texts[:_COVER_PAGES + 1])
    stated = read_stated_offer_for_sale(page_texts)["shares"]
    printed = (stated and stated["value"] == sum(shares)) or re.search(r"(?<![\d,])%s(?![\d,])" % f"{sum(shares):,}", cover)
    return table if printed else None


_ANNEXURE_HEAD_RX = re.compile(r"^\s*ANNEXURE\s+[A-Z0-9]+\s*[-–—:].{0,120}?SELLING\s+SHARE\s*HOLDERS", re.M)
_ANNEXURE_KIND_RX = re.compile(r"^(promoter\s+group|promoter|investor|corporate|individual|other)\s+selling\s+share\s*holders$", re.I)
_ANNEXURE_ROW_RX = re.compile(r"^(\d{1,3})\.\s+(.+?)\s+(?:up\s*to\s+)?(\[\s*[●•]\s*\]|\d{1,3}(?:,\d{2,3})+|\d+)[\^*#]*\s+"
                              r"Equity\s+Shares.*?aggregating\s+(?:up\s*)?to\s+(?:₹|Rs\.?)\s*(\d[\d,]*(?:\.\d+)?)\s*"
                              r"(million|lakhs?|crores?)", re.I)
_ANNEXURE_TOTAL_RX = re.compile(r"^total\b.*?(?:₹|Rs\.?)\s*(\d[\d,]*(?:\.\d+)?)", re.I)


def _printed_elsewhere(name, pages):
    """The spelling the rest of the document prints most for these letters. A justified table cell can break a
    name ("Nik unj"), so the cell is a name only as the document spells it elsewhere."""
    letters = re.sub(r"\s", "", name)
    rx = re.compile(r"(?<![A-Za-z])" + r"\s?".join(map(re.escape, letters)) + r"(?![A-Za-z])")
    found = Counter(m.group() for flat in pages for m in rx.finditer(flat)).most_common(2)
    if not found or found[0][1] < 2 or (len(found) > 1 and found[1][1] == found[0][1]):
        return None
    return found[0][0]


def _annexure_sellers(page_texts):
    """Every seller from the annexure's table, or None. The serial numbers run without a gap, each category adds
    to its printed total and all of them to the last total; otherwise a row was missed or misread."""
    at = next((n for n, (_i, t) in enumerate(page_texts) if _ANNEXURE_HEAD_RX.search(t or "")
               and any(_ANNEXURE_ROW_RX.match(" ".join(x.split())) for x in t.split("\n"))), None)
    if at is None:
        return None
    rows, kind, category, total, grand = [], None, 0, 0, None
    for index, text in page_texts[at: at + 6]:
        for raw in (text or "").split("\n"):
            line = " ".join(raw.split())
            heading, row, summed = _ANNEXURE_KIND_RX.match(line), _ANNEXURE_ROW_RX.match(line), _ANNEXURE_TOTAL_RX.match(line)
            if heading:
                kind = heading.group(1).upper().replace(" ", "_")
            elif row:
                if kind is None or int(row.group(1)) != len(rows) + 1:
                    return None
                rupees = round(float(row.group(4).replace(",", "")) * _UNIT_INR[row.group(5).lower()], 2)
                shares = None if row.group(3).startswith("[") else int(row.group(3).replace(",", ""))
                rows.append((row.group(2), kind, shares, rupees, row.group(5), line, index))
                category += rupees
                total += rupees
            elif summed and rows:
                stated = float(summed.group(1).replace(",", "")) * _UNIT_INR[rows[-1][4].lower()]
                if "=" in line or (not category and abs(stated - total) < 1):
                    grand = stated
                    break
                if abs(stated - category) >= 1:
                    return None
                category = 0
        if grand is not None:
            break
    if grand is None or not rows or abs(grand - total) >= 1:
        return None
    others = [" ".join((t or "").split()) for n, (_i, t) in enumerate(page_texts) if n != at]
    items = []
    for name, holder, shares, rupees, _unit, quote, page in rows:
        spelled = _printed_elsewhere(_NAME_MARK_RX.sub("", name), others)
        if spelled is None:
            return None
        items.append({"name": spelled, "holderType": holder, "sharesOffered": shares, "amountInr": rupees,
                      "quote": quote, "page": page})
    return {"state": "TABLE", "items": items, "page": items[0]["page"]}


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
    # "Nil" counts only as the table's own first words: further down it can be any cell, and this answer
    # removes a stored seller list.
    stated = any(re.fullmatch(r"not\s+applicable\.?|nil", _text(x), re.I) for x in body[:3])
    if not anchors and stated and not any(re.search(r"\d,\d", _text(x)) for x in body):
        return {"state": "STATED_NONE", "items": [], "reason": "no_offer_for_sale", "page": page}
    if not anchors:
        return _unreadable("seller_table_has_no_share_rows", page)
    holder_xs = [w["x0"] for x in body[anchors[0]:] for w in x["words"]
                 if w["x0"] < count_x and _HOLDER_WORD_RX.match(w["text"])]
    if not holder_xs:
        return _unreadable("seller_table_has_no_type_column", page)
    # A centred type cell can wrap "Selling" to the left of the word above it.
    wrapped = [w["x0"] for x in body[anchors[0]:] for w in x["words"]
               if w["x0"] < count_x and w["text"].lower() == "selling"]
    name_hi, type_hi = min(holder_xs + wrapped) - 3, count_x - 3
    header = body[: anchors[0]]
    # The cost-of-acquisition column is not part of the quantity: its figures would split an amount.
    cost_x = min((w["x0"] for x in header for w in x["words"]
                  if w["x0"] > count_x + 60 and re.match(r"weighted|waca", w["text"], re.I)), default=10_000)
    for line in header:
        # A name printed above its share line would be given to the row before it.
        if _HOLDER_RX.match(_column(line, name_hi, type_hi)):
            return _unreadable("seller_rows_are_not_top_aligned", page)
    items = []
    for i, start in enumerate(anchors):
        band = body[start: anchors[i + 1] if i + 1 < len(anchors) else len(body)]
        name = _NAME_MARK_RX.sub("", _join(_column(x, 0, name_hi) for x in band))
        kind = _join(_column(x, name_hi, type_hi) for x in band)
        rest = _join(_column(x, type_hi, cost_x - 3) for x in band)
        holder = _HOLDER_RX.match(kind)
        plain = not holder and _PLAIN_HOLDER_RX.match(kind)
        count = _COUNT_RX.match(rest)
        amount = _AMOUNT_RX.search(rest)
        if not (holder or plain) or not count or len(name) < 3 or len(name) > 200 or re.search(r"\d[\d,]{3}|\d\.\d|selling|shareholder", name, re.I):
            return _unreadable("seller_row_not_read", page)
        shares = None if count.group(1).startswith("[") else int(count.group(1).replace(",", ""))
        rupees = None
        if amount:
            rupees = round(float(amount.group(1).replace(",", "")) * _UNIT_INR[amount.group(2).lower()], 2)
        if shares is None and rupees is None:
            return _unreadable("seller_row_has_no_quantity", page)
        items.append({"name": name, "holderType": holder.group(1).upper().replace(" ", "_") if holder else "OTHER",
                      "sharesOffered": shares, "amountInr": rupees,
                      "quote": _join([name, kind, rest]), "page": page,
                      **({"classStated": False} if plain else {})})
    return {"state": "TABLE", "items": items, "page": page}


# ---------------------------------------------------------------------------------------------------------------
# Objects of the issue, read from the ruled table itself: the text stream breaks rows whose label wraps.

_OBJ_HEAD_RX = re.compile(r"utili[sz]ation(?:\s*,\s*proposed\s+schedule\s+of\s+implementation\s+and\s+deployment)?\s+of\s+(?:the\s+)?net\s+(?:fresh\s+)?(?:offer\s+|issue\s+)?proceeds", re.I)
_OBJ_END_RX = re.compile(r"^(?:total|net\s+(?:fresh\s+)?(?:offer\s+|issue\s+)?proceeds)\b", re.I)
_OBJ_SUBTOTAL_RX = re.compile(r"^sub[\s-]*total\b", re.I)
_OBJ_CALCULATION_RX = re.compile(r"\bgross\s+(?:offer\s+|issue\s+)?proceeds\b|\(less\)|\bless:", re.I)
# A project-cost table prints other figures than what the Net Proceeds pay for. A deployment schedule is read
# only when each row's first amount is exactly the sum of its year columns.
_OBJ_COST_RX = re.compile(r"\bcost\b|internal\s+accrual|already|deployed\s+(?:as|till|up\s?to)", re.I)
_OBJ_SCHEDULE_RX = re.compile(r"fiscal|\bFY\b|financial\s+year|deploy", re.I)
_OBJ_AMOUNT_RX = re.compile(r"^(?:up\s?to\s+)?(?:₹\s*)?(\d[\d,]*(?:\.\d+)?|\[\s*[●•]?\s*\])\s*(?:\(\d\)|[*^#@$])*$", re.I)
_OBJ_UNIT_RX = re.compile(r"(?:₹|\bRs\.?|\bINR|\bin)\s*(million|lakhs?|lacs?|crores?|thousands?)\b", re.I)
_OBJ_LETTERED_RX = re.compile(r"^\(?(?:[a-h]|[ivx]{1,4})\)\s")
_OBJ_MARKER_RX = re.compile(r"^\(?(?:[a-h]|[ivx]{1,4})[.)]$")
_OBJ_FACTOR = {"million": 0.1, "lakh": 0.01, "lakhs": 0.01, "lac": 0.01, "lacs": 0.01, "crore": 1.0, "crores": 1.0, "thousand": 0.0001, "thousands": 0.0001}
# A table that prints the total need, the part paid from the issue and the part paid from accruals.
_OBJ_PROCEEDS_COLUMN_RX = re.compile(r"(?:from|out\s+of)\s+(?:the\s+)?(?:(?:ipo|net|issue|offer|fresh)\s+(?:(?:issue|offer|fund)\s+)?proceeds"
                                      r"|proceeds\s+of\s+the\s+(?:fresh\s+)?(?:issue|offer))", re.I)
_OBJ_SERIAL_RX = re.compile(r"\d{1,2}[.)]?")


def _without_share_column(row, names):
    """The row with the figures under a "% of" heading blanked: a share of the total is not an amount."""
    shares = {p for p, name in names if re.search(r"percentage|%\s*(?:of\b|$)", name, re.I)
              and not re.search(r"amount|from\s+(?:the\s+)?(?:ipo|net|issue|offer)\s+proceeds", name, re.I)}
    if not shares:
        return row
    return ["" if c and _OBJ_AMOUNT_RX.match(c) and min((abs(k - p), p) for p, _n in names)[1] in shares else c
            for k, c in enumerate(row)]


def _join_wrapped_rows(cells):
    """One row per object, where a ruled row carries the rest of the numbered row above it."""
    out = []
    for row in cells:
        filled = [c for c in row if c]
        previous = out[-1] if out else []
        numbered = next((c for c in previous if c), "")
        if (filled and not row[0] and _OBJ_SERIAL_RX.fullmatch(numbered) and not _OBJ_SERIAL_RX.fullmatch(filled[0])
                and not any(_OBJ_AMOUNT_RX.match(c) and re.search(r"\d", c) for c in previous[1:])):
            out[-1] = [" ".join(x for x in pair if x) for pair in zip(previous, row)]
        else:
            out.append(row)
    return out


def _has_amount_column_before_proceeds(names):
    for position, name in names:
        if _OBJ_PROCEEDS_COLUMN_RX.search(name):
            return any(p < position and (re.search(r"amount|required|total|estimated|cost|fund", n, re.I)
                       or not re.search(r"particular|object|purpose|^s\b|^sr\b|serial|\bno\b|%|percent", n, re.I))
                       for p, n in names)
    return False


class _IssueColumnUnreadable(Exception):
    """A table with a total and a "From ... Proceeds" column whose figures cannot be told apart."""


def _object_row_figures(table):
    """The figures of each object row (not of a total row). Year columns that split a figure print it once more."""
    cells = [[re.sub(r"\s+", " ", c or "").strip() for c in row] for row in table]
    values = [{k: float(m.group(1).replace(",", "")) for k, m in enumerate(map(_OBJ_AMOUNT_RX.match, row))
               if m and not m.group(1).startswith("[")} for row in cells]
    first = next((k for k, found in enumerate(values) if found), len(cells))
    years = {k for row in cells[:first] for k, c in enumerate(row) if re.search(r"fiscal|\bFY\b|\b20\d\d-\d\d\b", c, re.I)}
    names = [(k, " ".join(c for c in column if c)) for k, column in enumerate(zip(*cells[:first])) if any(column)]
    rows = []
    for row, found in zip(cells[first:], values[first:]):
        words = " ".join(c for c in row if re.search(r"[A-Za-z]{3}", c))
        if not words or re.match(r"(?:sub[\s-]*)?total\b|net\s+proceeds", words, re.I):
            continue
        split = [v for k, v in found.items() if k in years]
        # "Balance to be incurred" and "deployed till date" repeat the cost, not what the issue pays.
        figures = [v for k, v in found.items() if not names or not re.search(
            r"balance|incurred|deployed\s+(?:till|as|up)", min((abs(k - p), p, n) for p, n in names)[2], re.I)]
        rows.append(figures + ([sum(split)] if len(split) >= 2 else []))
    return rows


def _may_be_total_cost(items, refused):
    """After a refused issue column, a figure read elsewhere is the issue's only if one object row of a refused
    table prints it twice: as the total and again as what the issue pays (a schedule may differ by up to 0.5%).
    Printed once, it may be the cost of the object."""
    def twice(amount):
        return any(sum(abs(value - amount) <= amount * 0.005 for value in row) >= 2 for row in refused)

    return any(i["printed_amount"] is not None and not twice(i["printed_amount"]) for i in items)


def _paid_from_issue(row, names):
    """The amount under the "From ... Proceeds" heading. When the row prints other sources too, one column must
    be that amount plus the rest. Each cell belongs to the nearest heading; ruled tables often shift a value."""
    under = {}
    for k, cell in enumerate(row):
        match = _OBJ_AMOUNT_RX.match(cell) if cell else None
        if match and not match.group(1).startswith("["):
            near = sorted((abs(k - p), p) for p, _name in names)
            if len(near) > 1 and near[0][0] == near[1][0]:
                return None  # halfway between two headings: whose figure it is cannot be told
            position = near[0][1]
            under.setdefault(position, []).append(float(match.group(1).replace(",", "")))
    proceeds = [p for p, name in names if _OBJ_PROCEEDS_COLUMN_RX.search(name)]
    if len(proceeds) != 1 or len(under.get(proceeds[0], [])) != 1:
        return None
    paid = under[proceeds[0]][0]
    # Year columns split what the issue pays; they are not another source.
    years = {p for p, name in names if p not in proceeds
             and re.search(r"fiscal|\bFY\b|financial\s+year|deploy", name, re.I)}
    others = [v for p, values in under.items() if p != proceeds[0] and p not in years for v in values]
    if all(v == paid for v in others):
        return paid
    total = max(others)
    if not any(total in values for p, values in under.items() if p < proceeds[0]):
        return None  # the total stands before the issue's share
    return paid if abs(paid + sum(others) - total - total) <= 0.011 else None


_TEXT_HEADER_RX = re.compile(r"particulars|amount|proceeds|objects?\b|₹|lakhs?|million|crores?|thousands?|^s\.?\s?r?\.?\s?no|^no\.?$|[):]\s*$", re.I)
_TEXT_LABEL_RX = re.compile(r"particulars|\bs\.?\s?no\b|estimated\s+amount|\bamount\b|\bfiscal\b|\[", re.I)
_TEXT_DANGLING_RX = re.compile(r"(?:\b(?:of|by|and|or|the|in|to|for|our|a)|,)$", re.I)
_TEXT_MONEY_RX = re.compile(r"(?<![\w./-])(?:\d{1,3}(?:,\d{2,3})*\.\d{2}|\d{1,3}(?:,\d{2,3})+)(?![\d%,.]\d)(?!%)")


def _starts_under_a_header(label, text):
    """The first row's label must follow the column headings, or its own first line was left behind."""
    lines = [ln.strip() for ln in (text or "").split("\n") if ln.strip()]
    head = " ".join(label.split()[:2]).lower()
    at = [k for k, ln in enumerate(lines) if head in ln.lower()]
    return bool(at) and all(k > 0 and _TEXT_HEADER_RX.search(lines[k - 1]) for k in at[:1])


def _collapsed(values):
    """Without immediate repeats: a schedule prints an amount again under its year."""
    return [v for k, v in enumerate(values) if k == 0 or v != values[k - 1]]


def _has_orphan_line(block):
    """One capitalised line between two priced numbered rows may be the first line of the second object,
    printed above its centred serial: which label it belongs to is unknown."""
    lines = [line.strip() for line in block.split("\n") if line.strip()]

    def row(line):
        return bool(re.match(r"\d{1,2}[.)]?\s", line) and (_TEXT_MONEY_RX.search(line) or "[" in line))

    return any(row(a) and row(c) and re.match(r"[A-Z]", b) and not row(b) and not _TEXT_MONEY_RX.search(b)
               for a, b, c in zip(lines, lines[1:], lines[2:]))


def _confirmed_text_table(page_texts):
    """A table whose rows carry no ruling lines, read from the running text and kept only when a second
    printing of it in the same document states the same amounts and no other (OD-337)."""
    read = objects_of_offer.read_objects_of_offer(page_texts)
    if read["state"] != "TABLE":
        return None
    items = read["items"]
    if any(i["check"] not in ("priced", "not_priced_yet") or len(i["label"]) > 220 or not i["label"][:1].isupper()
           or _TEXT_LABEL_RX.search(i["label"]) or _TEXT_DANGLING_RX.search(i["label"].strip()) for i in items):
        return None
    if not _starts_under_a_header(items[0]["label"], dict(page_texts).get(read["page"])):
        return None
    amounts = _collapsed([round(i["printed_amount"], 2) for i in items if i["printed_amount"] is not None])
    if not amounts or not any(re.search(r"general\s+corporate", i["label"], re.I) for i in items):
        return None
    printings = set()
    for index, text in page_texts:
        for end in re.finditer(r"general\s+corporate\s+purposes?[^\n]{0,40}\[", text or "", re.I):
            starts = [m.start() for m in re.finditer(r"(?im)^.*\b(?:particulars|objects?)\b.*$", text[:end.start()])]
            if not starts:
                continue
            block = text[starts[-1]:end.start()]
            found = _collapsed([round(float(n.replace(",", "")), 2) for n in _TEXT_MONEY_RX.findall(block)])
            if found == amounts and _has_orphan_line(block):
                return None
            if found == amounts:
                printings.add((index, starts[-1]))
            elif set(found) & set(amounts):
                return None  # another printing of this table states something else
    if len(printings) < 2:
        return None
    return {"items": items, "page": read["page"], "reason": None}


def _lost_object(row, later, started):
    """True when a row with no readable amount is an object rather than a heading over rows that carry it."""
    filled = [c for c in row if c]
    numbered = len(filled) > 1 and bool(_OBJ_MARKER_RX.match(filled[0]) or re.fullmatch(r"\d{1,2}[.)]?", filled[0]))
    if not started and not numbered:
        return any(re.search(r"\d[\d,]*\.\d+|\[\s*[●•]", c) for c in filled[1:])
    below = next(([c for c in r if c] for r in later if any(r)), [])
    return not any(_OBJ_LETTERED_RX.match(c) for c in below[:2])


_OBJ_NUMBERING_RX = re.compile(r"^(?:\([a-hA-H]\)|[a-h][.)]|[A-H]\))\s+(?=[A-Za-z]{2})")


def _without_breakdowns(items, lettered):
    """Lettered rows under a priced object split it, and are dropped when they add up to it. When they do not,
    what they are is unknown (None)."""
    kept, position = [], 0
    while position < len(items):
        parent = items[position]
        end = position + 1
        while position not in lettered and end in lettered:
            end += 1
        kept.append(parent)
        parts = items[position + 1:end]
        if parts and parent["printed_amount"] is not None:
            amounts = [p["printed_amount"] for p in parts]
            # A lettered list can also be a list of further objects: only rows that add up are a split.
            if None in amounts or abs(sum(amounts) - parent["printed_amount"]) > 0.011:
                return None
            if parent["label"].endswith(":"):  # "... availed by:" is finished by the rows it introduces
                names = "; ".join(p["label"].rstrip(" .;") for p in parts)
                parent = kept[-1] = {**parent, "label": parent["label"] + " " + names}
        else:
            kept.extend(parts)
        position = end
    for serial, item in enumerate(kept, 1):
        item["serial"] = serial
    return kept


def _objects_rows(table, unit):
    """Items of one ruled table, or None when it is not a complete objects table."""
    cells = [[re.sub(r"\s+", " ", c or "").strip() for c in row] for row in table]
    first = next((k for k, row in enumerate(cells) if any(_OBJ_AMOUNT_RX.match(c) for c in row[1:] if c)), len(cells))
    header = " ".join(c for row in cells[:first] for c in row)
    columns = " ".join(cells[0]) if cells else ""
    names = [(k, c) for k, c in enumerate(cells[0]) if c] if cells else []
    cells = cells[:1] + [_without_share_column(row, names) for row in cells[1:]]
    # When another amount column stands before "From / Out of Net Proceeds", the first figure on a row is not
    # what the issue pays: read that column by its heading.
    split = _has_amount_column_before_proceeds(names)
    if split:
        cells = _join_wrapped_rows(cells)
    elif _OBJ_COST_RX.search(header):
        return None
    schedule = bool(_OBJ_SCHEDULE_RX.search(header))
    # The proceeds calculation (gross, less expenses, net) is told by its row labels; a "% of Gross Proceeds"
    # column heading on the objects table is not one.
    if any(_OBJ_CALCULATION_RX.search(c) for row in cells[first:] for c in row):
        return None
    items, heading_open, ended, total, net_end = [], False, False, None, False
    of_which, stem, lettered = False, None, set()
    for k, row in enumerate(cells):
        filled = [c for c in row if c]
        if filled and re.match(r"of\s+which\b", filled[0], re.I) and items:
            of_which = True  # the rows below only split the object above
            continue
        if of_which and filled and (_OBJ_MARKER_RX.match(filled[0]) or _OBJ_LETTERED_RX.match(filled[0])):
            continue
        if len(filled) == 1 and _OBJ_AMOUNT_RX.match(filled[0]):
            continue  # a total printed without its label
        marker = len(filled) > 2 and bool(re.fullmatch(r"\(?[a-h][.)]", filled[0]))
        if marker:
            filled = filled[1:]
        elif len(filled) > 1 and re.fullmatch(r"\d{1,2}[.)]?", filled[0]):
            if not items and int(filled[0].rstrip(".)")) > 1:
                return None  # the rest of a table that began on an earlier page
            filled = filled[1:]
            of_which = False
        elif len(filled) > 2 and re.fullmatch(r"[A-H][.)]?", filled[0]):
            filled = filled[1:]
        if not filled:
            continue
        label = re.sub(r"\s*(?:\(\d\)|[*^#@$])+", "", filled[0]).strip()
        numbering = _OBJ_NUMBERING_RX.match(label)
        if numbering:
            label, marker = label[numbering.end():], True
        amounts = [m.group(1) for m in (_OBJ_AMOUNT_RX.match(c) for c in filled[1:]) if m]
        if _OBJ_SUBTOTAL_RX.match(label) or re.search(r"\b(?:issue|offer)[\s-]+(?:related\s+)?expenses?\b", label, re.I):
            continue
        if items and _OBJ_END_RX.match(label):
            ended = True
            net_end = label.lower().startswith("net")
            if amounts and not amounts[0].startswith("["):
                total = float(amounts[0].replace(",", ""))
            break
        if not amounts:
            if items and _OBJ_LETTERED_RX.match(label):
                continue  # a description under an object already priced
            if _lost_object(row, cells[k + 1:], bool(items)):
                return None  # a list with a row left out is not the filing's list
            heading_open = bool(items) or not re.search(r"particular|amount", " ".join(filled), re.I)
            stem = label if re.search(r"\b(?:for|towards|of)\s*:?$", label, re.I) else None
            continue
        numbers = [float(a.replace(",", "")) for a in amounts if not a.startswith("[")]
        printed = None if amounts[0].startswith("[") else numbers[0]
        if split and printed is not None:
            printed = _paid_from_issue(row, names)
            if printed is None:
                raise _IssueColumnUnreadable
        elif schedule and printed is not None:
            years = numbers[1:]
            if not years:
                return None
            whole = abs(sum(years) - printed) <= 0.011
            # A total estimated column before the net proceeds column: the years add up to the second.
            second = len(years) >= 2 and years[0] <= printed and abs(sum(years[1:]) - years[0]) <= 0.011
            if whole == second:
                return None  # neither adds up, or both do and the column cannot be told
            printed = printed if whole else years[0]
        elif printed is not None and len(set(numbers)) > 1:
            return None  # two different amounts and nothing proves which one the issue pays
        if marker:
            if stem:  # its own object: the row above is only the first words of its name
                label = stem.rstrip(" :") + " " + label
            else:
                lettered.add(len(items))
            label = label[:1].upper() + label[1:]
        else:
            stem = None
        items.append({"serial": len(items) + 1, "label": label, "printed_amount": printed, "printed_unit": unit,
                      "amount_cr": None if printed is None else round(printed * _OBJ_FACTOR[unit], 4),
                      "check": "not_priced_yet" if printed is None else "priced", "quote": " ".join(filled)})
        heading_open = False
    items = _without_breakdowns(items, lettered)
    if items is None:
        return None
    ends_on_gcp = bool(items) and re.search(r"general\s+corporate", items[-1]["label"], re.I) and not heading_open
    priced = [i["printed_amount"] for i in items if i["printed_amount"] is not None]
    if not priced or not (ended or ends_on_gcp) or any(not i["label"][:1].isalpha() and not i["label"].startswith("(") for i in items):
        return None
    # A list of liabilities or suppliers also has "Particulars" and a total: the objects table names one of these.
    if not net_end and not any(re.search(r"general\s+corporate", i["label"], re.I) for i in items):
        return None
    if total is not None:
        all_priced = len(priced) == len(items)
        if sum(priced) > total * 1.01 or (all_priced and sum(priced) < total * 0.99):
            return None
    return items


def objects_amounts_conflict(ruled, running):
    """True when the same object carries a slightly different amount in the running-text table: the document
    contradicts itself (Jayesh Logistics, 71.37 and 71.50). A wild difference is the text reader's misread."""
    by_serial = {i["serial"]: i.get("amount_cr") for i in running}
    for item in ruled:
        mine, other = item.get("amount_cr"), by_serial.get(item["serial"])
        if mine and other and 0 < abs(mine - other) < 0.05 * mine:
            return True
    return False


_OBJ_FILLER = frozenset("to fund funding the of for towards up our company expenditure requirement requirements and a".split())


def _object_words(label):
    return set(re.findall(r"[a-z]+", label.lower())) - _OBJ_FILLER


def conflict_is_provable(ruled, running, ruled_page, running_page):
    """True only when the difference can be told to a reader as the filing's own: two pages, the same list in the
    same unit, every other object equal, and the differing one the same object by its words. A shifted or split
    text read, or one side rounded to whole units, proves nothing."""
    # A heading page next to the table's page can be the same table; a row with a second figure may be a
    # total-cost or schedule column.
    if abs(ruled_page - running_page) <= 1 or len(ruled) != len(running):
        return False
    differing = 0
    for mine, other in zip(ruled, running):
        a, b = mine.get("printed_amount"), other.get("printed_amount")
        if mine.get("printed_unit") != other.get("printed_unit") or (a is None) != (b is None):
            return False
        if a != b and (round(a, 1) == b or round(b, 1) == a):
            return False
        if a is not None and any(len(re.findall(r"\d[\d,]*\.\d+", row.get("quote", ""))) != 1 for row in (mine, other)):
            return False
        if a == b:
            continue
        words, theirs = _object_words(mine["label"]), _object_words(other["label"])
        if float(a).is_integer() or float(b).is_integer() or not words or len(words & theirs) < 0.6 * len(words | theirs):
            return False
        differing += 1
    return differing > 0


def _join_split_initials(items, page_texts):
    """Some documents print "F unding"; join only when the whole word is printed elsewhere in the document."""
    words = {w for _i, t in page_texts for w in re.findall(r"[a-z]{3,}", (t or "").lower())}

    def join(match):
        whole = match.group(1) + match.group(2)
        return whole if whole.lower() in words else match.group(0)

    for item in items:
        label = re.sub(r"(?<=\w)- (?!(?:and|or)\s)(?=\w)", "-", re.sub(r"\b([A-Z]) ([a-z]{2,})\b", join, item["label"]))
        item["label"] = label.rstrip(" ;,")
        if item.get("quote"):
            item["quote"] = re.sub(r"\b([A-Z]) ([a-z]{2,})\b", join, item["quote"])
    return items


# A capital standing alone before a fragment ("F unding") that the document never prints whole. "Unit B of"
# and "Block C at" are names, and "A new plant" starts a sentence.
_BROKEN_WORD_RX = re.compile(r"^(?!A new\b)[A-Z] [a-z]{2,}|\b[B-HJ-Z] (?!(?:of|at|in|on|to|by|is|and|or|for|from|with|the|"
                             r"unit|block|phase|wing|facility|plant)\b)[a-z]{2,}")


def _whole_words_only(result):
    if any(_BROKEN_WORD_RX.search(i["label"]) for i in result["items"]):
        return {"items": [], "page": result["page"], "reason": "objects_text_has_broken_words"}
    return result


def read_objects_table(page_texts, tables_for_page):
    """{"items", "page", "reason"}: the objects table, only when every table that qualifies says the same."""
    found, refused, refused_page, proven = [], [], None, False
    for pos, (index, text) in enumerate(page_texts):
        if not _OBJ_HEAD_RX.search(text or ""):
            continue
        for page_index, page_text in page_texts[pos:pos + 2]:
            for table in tables_for_page(page_index):
                header = " ".join(c or "" for row in table[:3] for c in row)
                if not re.search(r"particular", header, re.I):
                    continue
                unit = _OBJ_UNIT_RX.search(header) or _OBJ_UNIT_RX.search(page_text or "")
                if not unit:
                    continue
                try:
                    items = _objects_rows(table, unit.group(1).lower())
                except _IssueColumnUnreadable:
                    refused += _object_row_figures(table)
                    refused_page = page_index
                    continue
                if items:
                    proven = proven or _has_amount_column_before_proceeds(
                        [(k, re.sub(r"\s+", " ", c)) for k, c in enumerate(table[0]) if c])
                    found.append((page_index, items))
        if found:
            break
    if not found:
        fallback = _confirmed_text_table(page_texts)
        if not fallback:
            proven = objects_layouts.read(page_texts, tables_for_page) or objects_layouts.read_numbered_text(
                page_texts, objects_of_offer.read_objects_of_offer(page_texts))
            if proven:
                proven["items"] = _join_split_initials(proven["items"], page_texts)
                return _whole_words_only({**proven, "reason": None})
            return {"items": [], "page": None, "reason": "objects_table_not_found"}
        if refused_page is not None and _may_be_total_cost(fallback["items"], refused):
            return {"items": [], "page": refused_page, "reason": "objects_issue_column_unreadable"}
        fallback["items"] = _join_split_initials(fallback["items"], page_texts)
        return _whole_words_only(fallback)
    amounts = {tuple(i["printed_amount"] for i in items) for _p, items in found}
    if len(amounts) > 1:
        return {"items": [], "page": found[0][0], "reason": "objects_tables_disagree"}
    if refused_page is not None and not proven and _may_be_total_cost(found[0][1], refused):
        return {"items": [], "page": refused_page, "reason": "objects_issue_column_unreadable"}
    running = objects_of_offer.read_objects_of_offer(page_texts)
    if running["state"] == "TABLE" and objects_amounts_conflict(found[0][1], running["items"]):
        provable = conflict_is_provable(found[0][1], running["items"], found[0][0], running["page"])
        return {"items": [], "page": found[0][0],
                "reason": "objects_figures_differ_between_pages" if provable else "objects_tables_disagree"}
    return _whole_words_only({"items": _join_split_initials(found[0][1], page_texts), "page": found[0][0],
                              "reason": None})

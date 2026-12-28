"""Tables that report ANOTHER company's figures (row E-subsidiary-net-worth).

An offer document prints the figures of its subsidiaries, associates and group companies under the same
labels as its own ("Net Worth", "PAT"). Every figure reader takes pages through here first, so such a
table is never read. A table is another company's when the sentence or heading that introduces it names
that company (in full, or by the short name the document gives it) or calls it a subsidiary, group
company, associate, joint venture or promoter company.
"""
import re

_SUFFIX = (r"(?:Private\s+Limited|Pvt\.?\s*Ltd\.?|Pte\.?\s*Ltd\.?|Limited|Ltd\.?|LLP|LLC|Inc\.?|"
           r"FZE|FZCO|DMCC|GmbH)(?![a-z])")
_WORDS = r"((?:[A-Z][A-Za-z0-9&'.-]*[ \t]+(?:\([A-Za-z]+\)[ \t]+|and[ \t]+|&[ \t]+)?){1,7})"
_NAME = re.compile(_WORDS + "(%s)" % _SUFFIX)
# A heading may print the whole name in capitals, suffix included.
_HEADED_NAME = re.compile(_WORDS + "((?i:%s))" % _SUFFIX)
# The short name a document gives a company: ("Altra Agro"), (“ATSPL”).
_DEFINED = re.compile(r"(?<![a-z])(%s)\s*\(\s*(?:(?:hereinafter\s+)?(?:referred\s+to\s+as\s+)?(?:the\s+)?)?"
                      r"[“\"]([A-Za-z][^”\"]{1,30})[”\"]\s*\)" % _SUFFIX)
_COVER = re.compile(r"([A-Z][A-Z0-9&'.-]*(?:[ \t]+[A-Z0-9&'().-]+)*?)[ \t]+LIMITED\W*$")
_FORMER = re.compile(r"formerly\s+(?:known\s+as\s+)?[“\"]?([A-Z][A-Za-z0-9&'. -]{2,60}?%s)" % _SUFFIX, re.I)
_LEADING = re.compile(r"^(?:of|the|our|in|by|and|with|for|to|from|as|at|m s)\s+")

# What says "the table that follows is the financial record of ...".
_CUE = re.compile(
    r"\b(?:financial\s+(?:snapshot|highlights?|details|information|results|performance|position|data|statements?)"
    r"|(?:key\s+)?financials|net\s*worth|balance\s+sheet|details\s+of\s+(?:the\s+)?revenue"
    r"|key\s+performance\s+indicators|financial\s+ratios)\b", re.I)
_ROLE = re.compile(
    r"\b(?:subsidiar(?:y|ies)|group\s+compan(?:y|ies)|associates?(?:\s+compan(?:y|ies))?|joint\s+ventures?|"
    r"promoter\s+(?:group\s+)?(?:compan(?:y|ies)|entit(?:y|ies)))\b", re.I)
# The issuer speaking of itself: the table is its own, consolidated or not.
_OWN = re.compile(r"\bof\s+(?:our|the)\s+company\b|\brestated\s+(?:consolidated\b|standalone\s+financial|financial)"
                  r"|\bour\s+company\s+and\b", re.I)
# A lead-in points at the table under it; a heading is a short line. Running prose does neither.
_LEADS = re.compile(r"\b(?:below|following|as\s+under|as\s+follows|set\s+(?:out|forth))\b|:\s*$", re.I)
_HEADING = 90
_NUMBER = re.compile(r"\(?-?\d[\d,]*(?:\.\d+)?\)?%?")
# The fiscal years and period-end days a lead-in names are words of the sentence, never a table's figures.
_DATE_WORDS = re.compile(
    r"\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}\b"
    r"|\b(?:19|20)\d{2}\b(?![.,]\d)")
# A table's column header: it opens with "Particulars", or holds nothing but its dates. No lead-in runs into it.
_HEADER_WORDS = re.compile(r"\b(?:fiscals?|financial|year|period|ended|as|at|on|fy|and)\b|[^A-Za-z]", re.I)
_MAX_GAP = 100
_TABLE_STARTS_WITHIN = 14
_TABLE_REACH = 45
_PROSE = 72


# Words that open a heading or a sentence, never a company's short name.
_NOT_A_NAME = frozenset(
    "financial finance year fiscal sebi icdr regulations offer issue company companies our the of net worth return "
    "report statement statements information restated note notes summary key schedule part board equity share shares "
    "total other particulars annexure section chapter india indian and".split())


def _key(text):
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower().replace("&", " and ")).split())


def _suffix_kind(suffix):
    s = _key(suffix)
    return {"ltd": "limited", "pvt ltd": "private limited", "pte ltd": "pte ltd"}.get(s, s)


def issuer_names(page_texts):
    """The issuer's own full names (its cover name and former names), each with its suffix."""
    own = set()
    for _page, text in page_texts[:3]:
        for line in (text or "").split("\n"):
            m = _COVER.search(line.strip())
            if m and not re.search(r"\bPRIVATE$", m.group(1).strip()) and " " in _key(m.group(1)):
                own.add((_key(m.group(1)), "limited"))
                break
        if own:
            break
    mine = [k for k, _s in own]
    for _page, text in page_texts[:4]:
        flat = " ".join((text or "").split("\n"))
        for found in _FORMER.finditer(flat):
            # A registrar's or lead manager's former name is not the issuer's.
            if not any(k in _key(flat[max(0, found.start() - 120):found.start()]) for k in mine):
                continue
            m = _NAME.search(found.group(1))
            if m:
                own.add((_key(m.group(1)), _suffix_kind(m.group(2))))
    return own


def _is_own(name_key, kind, own):
    return any(name_key.endswith(k) and kind == s for k, s in own)


def other_company_names(page_texts, own):
    """Every name (full, short, and first two words) the document uses for a company other than the issuer."""
    own_starts = {" ".join(k.split()[:2]) for k, _s in own}
    own_keys = {k for k, _s in own}
    names = set()
    for _page, text in page_texts:
        flat = " ".join((text or "").split("\n"))
        for m in _NAME.finditer(flat):
            key = _LEADING.sub("", _key(m.group(1)))
            kind = _suffix_kind(m.group(2))
            words = key.split()
            if not words or _is_own(key, kind, own):
                continue
            names.add("%s %s" % (key, kind))
            start = " ".join(words[:2])
            if len(words) >= 2 and start not in own_starts and not _NOT_A_NAME.intersection(words[:2]):
                names.add(start)
        for m in _DEFINED.finditer(flat):
            short = _key(m.group(2))
            before = _key(flat[max(0, m.start() - 90):m.start()])
            if (len(short) >= 3 and short not in ("company", "our company", "the company", "issuer")
                    and short not in own_keys and not any(before.endswith(k) for k in own_keys)):
                names.add(short)
    return names


def _introduces_other(sentence, names, own):
    """True when `sentence` presents the figures of a company that is not the issuer."""
    if not (_LEADS.search(sentence) or len(sentence.strip()) < _HEADING):
        return False
    cues = [c for c in _CUE.finditer(sentence) if not sentence[:c.start()].rstrip().lower().endswith(" our")]
    if not cues or _OWN.search(sentence):
        return False
    subjects = [m.span() for m in _ROLE.finditer(sentence)]
    low = " %s " % _key(sentence)
    if any(" %s " % n in low for n in names):
        for m in re.finditer(r"[A-Za-z0-9&][A-Za-z0-9&'.-]*", sentence):
            rest = _key(sentence[m.start():m.start() + 80])
            if any(rest == n or rest.startswith(n + " ") for n in names):
                subjects.append((m.start(), m.start() + 1))
    for cue in cues:
        for start, end in subjects:
            between = sentence[cue.end():start] if start >= cue.end() else sentence[end:cue.start()]
            if len(between) > _MAX_GAP or re.search(r"[.;]\s+[A-Z]|\bour\s+company\b", between):
                continue
            # "net worth of our Company ... Subsidiary": the issuer is named as the subject.
            if any(k in _key(between) for k, _s in own):
                continue
            # A forward link says "of / for X"; a backward one says "X's financial ..." or "X: financial ...".
            if start >= cue.end():
                if re.search(r"\b(?:of|for|by)\b", sentence[cue.end():start]):
                    return True
            elif len(between.strip(" '’s:–-")) == 0:
                return True
    return False


_PATTERN_OF = re.compile(r"\bshare\s*holding\s+pattern\s+(?:[a-z]+\s+){0,3}?of\s+", re.I)
_ROLE_FIRST = re.compile(r"(?:(?:our|the|its)\s+)?(?:(?:wholly[- ]owned|material|indian|foreign)\s+)?(?:%s)" % _ROLE.pattern, re.I)


_MS = re.compile(r"m\s*/\s*s\.?\s*", re.I)
_ISSUER_SELF = re.compile(r"(?:our|the)\s+company\b", re.I)
_ITEM = r"(?:\(?[0-9ivxa-h]{1,3}[.)]\s*)?"
_NAME_LINE = re.compile(_ITEM + r"(?:[Mm]\s*/\s*[Ss]\.?\s*)?" + _HEADED_NAME.pattern + r"\s*:?")
_BARE_HEADING = re.compile(_ITEM + r"share\s*holding\s+pattern\b(?!\s+(?:[a-z]+\s+){0,3}?of\b)", re.I)
# "For the shareholding pattern of X, see page 200" points elsewhere: it heads nothing on this page.
_REFERS = re.compile(r"(?:\bfor\s+(?:details|further|more|the)\b|\b(?:refer|see)\b)[^.]{0,60}$", re.I)
_POINTS = re.compile(r"\b(?:see|refer|on\s+page|page\s+(?:no\.?\s*)?\d)", re.I)


def _is_cross_reference(flat, found):
    sentence = re.split(r"[.;:]\s+", flat[max(0, found.start() - 100):found.start()])[-1]
    return bool(_REFERS.search(sentence) and _POINTS.search(flat[found.end():found.end() + 150]))


def _names_other(name, own):
    return bool(name and own and not _is_own(_key(name.group(1)), _suffix_kind(name.group(2)), own))


def another_company_s_pattern(text, own):
    """True when the page heads its shareholding pattern as a subsidiary's or another named company's."""
    lines = [" ".join(line.split()) for line in (text or "").split("\n") if line.strip()]
    flat = " ".join(lines)
    for found in _PATTERN_OF.finditer(flat):
        if _is_cross_reference(flat, found):
            continue
        prefix = _MS.match(flat, found.end())
        start = prefix.end() if prefix else found.end()
        tail = flat[start:start + 90]
        if _ISSUER_SELF.match(tail):
            continue
        if _ROLE_FIRST.match(tail) or _names_other(_HEADED_NAME.match(tail), own):
            return True
    # The name may stand alone on the line above a heading that names nobody.
    return any(
        len(heading) < _HEADING and _BARE_HEADING.match(heading)
        and _names_other(name := _NAME_LINE.fullmatch(lines[at - 1]), own)
        and not _ends_the_issuers_name(lines[:at - 1], name, own)
        for at, heading in enumerate(lines) if at
    )


def _ends_the_issuers_name(before, name, own):
    """True when the name line is the tail of the issuer's name, wrapped over one or two lines above it."""
    return any(
        (_key(" ".join(before[-n:]) + " " + name.group(1)) + " " + _suffix_kind(name.group(2))).endswith(f"{k} {s}")
        for n in (1, 2) if len(before) >= n for k, s in own
    )


def _numbers(line):
    return len(_NUMBER.findall(line))


def _column_header(line):
    if line.lstrip().lower().startswith("particulars"):
        return True
    dates = _DATE_WORDS.findall(line)
    return len(dates) >= 2 and not _HEADER_WORDS.sub("", _DATE_WORDS.sub(" ", line))


def _figures(line):
    """How many numbers on the line are not dates."""
    return _numbers(_DATE_WORDS.sub(" ", line))


def _table_end(lines, start):
    """Index after the table that follows line `start`, or None when no table follows."""
    first = next((i for i in range(start, min(start + _TABLE_STARTS_WITHIN, len(lines)))
                  if _numbers(lines[i]) >= 2 and len(lines[i]) < _PROSE + 30), None)
    if first is None:
        return None
    end = first
    for i in range(first, min(first + _TABLE_REACH, len(lines))):
        line = lines[i]
        if _OWN.search(line) or re.search(r"\bour\s+company\b", line, re.I):
            break
        if len(line) >= _PROSE and _numbers(line) < 2:
            break
        end = i + 1
    return end


def other_company_spans(flat, names, own):
    """(first line, line after the last, introducing sentence) for each other company's table."""
    for at, line in enumerate(flat):
        if not _CUE.search(line):
            continue
        # The lead-in may wrap over two or three lines.
        sentence = line
        last = at
        while (last + 1 < len(flat) and last - at < 2 and not re.search(r"[:.]\s*$", sentence)
               and _figures(flat[last + 1]) < 2 and not _column_header(flat[last + 1])):
            last += 1
            sentence += " " + flat[last]
        if at and not re.search(r"[:.]\s*$", flat[at - 1]) and _numbers(flat[at - 1]) < 2:
            sentence = flat[at - 1] + " " + sentence
        if not _introduces_other(sentence, names, own):
            continue
        end = _table_end(flat, last + 1)
        # The sentence itself stays: readers refuse a page on words it may carry ("we did not audit").
        if end is not None:
            yield last + 1, end, sentence


def without_other_companies(page_texts, own=None):
    """`page_texts` with every line of another company's table emptied (line numbers are unchanged)."""
    own = issuer_names(page_texts) if own is None else own
    names = other_company_names(page_texts, own)
    pages = [(i, (text or "").split("\n")) for i, text in page_texts]
    flat, where = [], []
    for n, (_i, lines) in enumerate(pages):
        for k, line in enumerate(lines):
            flat.append(line)
            where.append((n, k))
    out = [list(lines) for _i, lines in pages]
    for start, end, _sentence in other_company_spans(flat, names, own):
        for at in range(start, end):
            n, k = where[at]
            out[n][k] = ""
    return [(i, "\n".join(out[n])) for n, (i, _lines) in enumerate(pages)]

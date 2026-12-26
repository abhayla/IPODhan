"""Offer terms the price band advert reader prints, read from the offer document itself (F-242).

Spec: data-sourcing-pull-model.md section 2.5.6 (OD-164) and OD-96. The fields below carry the
manifest documentType PRICE_BAND_AD, whose family (scraper/config/document-families.json) is
PRICE_BAND_AD, RHP, PROSPECTUS and DRHP, so an offer document may answer them. Until this module
they were read only by `extract_price_band_ad`, which `run()` calls for adverts alone.

The advert reader is NOT reused for offer documents. Measured on the NSE DRHP (d88fad44) and 12
other real DRHPs: its patterns match the advert's newspaper wording, not the SEBI ICDR prose of an
offer document, and run over 600 pages its first-match readers return wrong values (the business
description became a US securities-law paragraph; issue_structure read FRESH_AND_OFS for a pure
offer for sale). These readers match the offer document's own mandated sentences instead.

Fail closed. Every reader collects EVERY occurrence in the document; it answers only when all of
them agree. Answer states (answer_states.py):
    printed      -> VALUE
    not found    -> MISSED (reason `<field>_sentence_not_found`)
    unfilled     -> MISSED (the sentence prints "[*]", as a DRHP does before the RHP)
    ambiguous    -> MISSED (reason names both readings)
    check failed -> MISSED (allocation that does not add up)
A miss never clears a stored value (OD-153), and these readers never count as a failed check, so
they cannot turn a document's extraction status PARTIAL. No reader here emits STATED_NOT_PRINTED
or REFUSED: an offer document's silence on an advert field is not a statement that it is absent.
"""

import datetime
import re

_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september",
           "october", "november", "december"]
PLACEHOLDER = re.compile(r"\[\s*[●•*]?\s*\]")

DESIGNATED_RX = re.compile(
    r"Designated\s+Stock\s+Exchange\s+(?:shall\s+be|will\s+be|is)\s+(?:the\s+)?"
    r"(\[\s*[●•*]?\s*\]|(?:National\s+Stock\s+Exchange\s+of\s+India\s+Limited|BSE\s+Limited"
    r"|NSE|BSE)\b)", re.I)

# "This Offer is being made through the Book Building Process in compliance with Regulations 6(1)
# and 32(1)". Only a sentence that names the Book Building Process is read: the persister turns this
# citation into issue_type BOOK_BUILDING, and "made in terms of Regulation 6(1)" alone does not say
# the offer is book built.
REGULATION_RX = re.compile(
    r"Book\s+Building\s+Process,?\s+(?:in\s+compliance\s+with|in\s+accordance\s+with|in\s+terms\s+of"
    r"|pursuant\s+to|under)\s+Regulations?\s+(\d+\s*\(\s*\d+\s*\))", re.I)

UPI_RX = re.compile(
    r"UPI\s+mandate\s+end\s+time(?:\s+and\s+date)?\s+(?:shall\s+be|was)\s+(?:at\s+)?"
    r"(\d{1,2})[.:](\d{2})\s*(a\.?\s?m|p\.?\s?m)\.?", re.I)

_PORTION = (r"(?:not\s+(?:more|less)\s+than|at\s+least)\s+(\d+(?:\.\d+)?)\s*%\s+of\s+the\s+"
            r"(?:Net\s+)?(?:Offer|Issue)\s+"
            r"(?:shall\s+be|was|were)\s+(?:made\s+)?(?:available\s+for\s+allocation|allocated|allotted)\s+"
            r"(?:on\s+a\s+proportionate\s+basis\s+)?to\s+")
# The SME layout (Chapter IX) names the retail category "Individual Bidders/Investors" (R K Fashion
# DRHP); "Non-Institutional" cannot match it because the category word must follow "to ".
ALLOCATION_RX = {
    "qib_pct": re.compile(_PORTION + r"(?:QIBs?|Qualified\s+Institutional\s+Buyers)\b", re.I),
    "nii_pct": re.compile(_PORTION + r"(?:NIBs?|NIIs?|Non[-\s]{0,2}Institutional\s+(?:Bidders|Investors))\b",
                          re.I),
    "retail_pct": re.compile(_PORTION + r"(?:RIBs?|RIIs?|(?:Retail\s+)?Individual\s+(?:Bidders|Investors))\b",
                             re.I),
}


# E-DOC-pr1c: the bid window an RHP or final prospectus states. Three printed forms: the definition
# ("the date on which the Designated Intermediaries started accepting Bids, being Tuesday, January 13,
# 2026"), the timetable ("BID/OFFER OPENED ON ...", "Bid/Issue Opening Date Friday, ...") and the SME
# definition ("Issue Opening Date December 15, 2026, i.e., ..."). A DRHP prints "[*]" and matches none.
_DATE = (r"(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s*)?"
         r"((?:January|February|March|April|May|June|July|August|September|October|November|December)"
         r"\s+\d{1,2},?\s*20\d\d)")
_MARKS = r"[\s:#*^]*"


def _bid_date_patterns(accepting, past, noun):
    return (
        re.compile(accepting + r",\s*being,?\s*" + _DATE, re.I),
        re.compile(r"(?:BID\s?/\s?(?:OFFER|ISSUE)|ISSUE|OFFER)\s+" + past + r"\s+ON" + _MARKS + _DATE, re.I),
        # "Bid/" is required: a bare "Issue opening date" also heads the tables of earlier issues.
        re.compile(r"Bid\s?/\s?(?:Offer|Issue)\s+" + noun + r"\s+Date\s*(?:\(\d\)\s*)?"
                   + _MARKS + _DATE, re.I),
    )


BID_DATE_RX = {
    "open_date": _bid_date_patterns(
        r"(?:start|started|shall\s+start)\s+accepting\s+(?:the\s+)?Bids(?:\s+for\s+the\s+(?:Offer|Issue))?",
        r"OPEN(?:ED|S)", r"Opening"),
    "close_date": _bid_date_patterns(
        r"(?:did|will|shall)\s+not\s+accept\s+any\s+Bids(?:\s+for\s+the\s+(?:Offer|Issue))?",
        r"CLOSE(?:D|S)", r"Closing"),
}
# "one Working Day prior to the Bid/Offer Opening Date, Friday, ..." names the anchor day.
# ... or the label is the anchor investors' own.
_ANCHOR_DAY_RX = re.compile(r"(?:prior\s+to\s+(?:the\s+)?|anchor(?:\s+investors?)?(?:\s+portion)?[\s:#*^()\d]*)$", re.I)
# A label right after another label is a column header row: the dates that follow belong to all the
# columns, and the first one is usually the anchor day.
_LABEL_BEFORE_RX = re.compile(r"(?:Bidding\s+Date|(?:Open(?:s|ed)?|Close[sd]?)\s+on|(?:Opening|Closing)\s+Date)[\s:#*^()\d]*$",
                              re.I)
# "Issue opened on" without "Bid/" also tells the story of earlier issues.
_PAST_TENSE_RX = re.compile(r"^(?:ISSUE|OFFER)\s+(?:OPENED|CLOSED)\b", re.I)
_PROGRAMME_RX = re.compile(r"PROGRAM", re.I)


def _iso_date(printed):
    month, day, year = re.match(r"(\w+)\s+(\d{1,2}),?\s*(\d{4})", printed).groups()
    try:
        return datetime.date(int(year), _MONTHS.index(month.lower()) + 1, int(day)).isoformat()
    except ValueError:
        return None


def read_bid_dates(text, offsets, emit):
    """Open and close dates, written only when every printed form agrees and open <= close."""
    found = {}
    for name, patterns in BID_DATE_RX.items():
        readings = []
        for rx in patterns:
            for m in rx.finditer(text):
                before = text[max(0, m.start() - 40):m.start()]
                if _ANCHOR_DAY_RX.search(before) or _LABEL_BEFORE_RX.search(before):
                    continue
                if (_PAST_TENSE_RX.match(m.group(0))
                        and not _PROGRAMME_RX.search(text[max(0, m.start() - 300):m.start()])):
                    continue
                iso = _iso_date(m.group(1))
                if iso:
                    readings.append((iso, _page_at(offsets, m.start())))
        found[name] = _consensus(readings)
    open_date, close_date = found["open_date"][0], found["close_date"][0]
    if open_date and close_date and open_date > close_date:
        reason = "bid_dates_out_of_order: %s after %s" % (open_date, close_date)
        found = {name: (None, page, reason) for name, (_v, page, _r) in found.items()}
    for name, (value, page, reason) in found.items():
        _emit(emit, name, value, page, reason, "bid_date_consensus")


def _joined(page_texts):
    """(text, offsets): every page joined with spaces, so a sentence wrapped over lines matches, and
    the start offset of each page so a match can name its page."""
    parts, offsets, pos = [], [], 0
    for i, t in page_texts:
        flat = re.sub(r"\s+", " ", t or "")
        offsets.append((pos, i))
        parts.append(flat)
        pos += len(flat) + 1
    return " ".join(parts), offsets


def _page_at(offsets, pos):
    page = None
    for start, i in offsets:
        if start > pos:
            break
        page = i
    return page


def _consensus(readings):
    """readings: [(value, page)]. -> (value, first page, None) when all agree, else
    (None, None, reason)."""
    if not readings:
        return None, None, "not_found"
    values = []
    for v, _p in readings:
        if v not in values:
            values.append(v)
    if len(values) > 1:
        return None, None, "ambiguous: %s" % " vs ".join(str(v) for v in values)
    return values[0], readings[0][1], None


def _exchange(token):
    t = re.sub(r"\s+", " ", token).strip().upper()
    if PLACEHOLDER.fullmatch(token.strip()):
        return None
    if t in ("NSE", "NATIONAL STOCK EXCHANGE OF INDIA LIMITED"):
        return "NSE"
    if t in ("BSE", "BSE LIMITED"):
        return "BSE"
    return None


def _emit(emit, name, value, page, reason, check_name):
    if reason is None:
        emit.put(name, value, page, check_name, (True, "%s" % value))
    else:
        emit.null(name, "%s_%s" % (name, reason) if reason == "not_found" else reason, page)


def read_designated_exchange(text, offsets, emit):
    readings, unfilled = [], False
    for m in DESIGNATED_RX.finditer(text):
        ex = _exchange(m.group(1))
        if ex is None:
            unfilled = True
            continue
        readings.append((ex, _page_at(offsets, m.start())))
    value, page, reason = _consensus(readings)
    if reason == "not_found" and unfilled:
        reason = "designated_exchange_not_yet_filled"
    _emit(emit, "designated_stock_exchange", value, page, reason, "designated_exchange_consensus")


def read_book_building_regulation(text, offsets, emit):
    readings = [(re.sub(r"\s+", "", m.group(1)), _page_at(offsets, m.start()))
                for m in REGULATION_RX.finditer(text)]
    value, page, reason = _consensus(readings)
    _emit(emit, "book_building_regulation", value, page, reason, "regulation_consensus")


def read_upi_cutoff(text, offsets, emit):
    readings = []
    for m in UPI_RX.finditer(text):
        hh, mm = int(m.group(1)), int(m.group(2))
        if not (1 <= hh <= 12 and 0 <= mm <= 59):
            continue
        if m.group(3).lower().startswith("p") and hh != 12:
            hh += 12
        readings.append(("%02d:%02d" % (hh, mm), _page_at(offsets, m.start())))
    value, page, reason = _consensus(readings)
    _emit(emit, "upi_cutoff_time", value, page, reason, "upi_cutoff_consensus")


# An SME offer document prints the regulation's limits and, beside them, the split it actually made:
# "we have allocated ... not more than 1% of the Net Issue to QIB".
_ALLOCATED_RX = re.compile(r"\bwe\s+have\s+allocated\b", re.I)
_ALLOCATED_PCT_RX = re.compile(r"not\s+(?:more|less)\s+than\s+(\d+(?:\.\d+)?)\s*%\s*of\s+the\s+Net\s+(?:Offer|Issue)", re.I)
_REG_LIMITS = {"qib_pct": 50.0, "nii_pct": 15.0, "retail_pct": 35.0}
_ALLOCATED_REACH = 320


def _split_allocated(text):
    """(values, page position) when the document's own "we have allocated" sentences settle a split its
    statements of the limits leave ambiguous, else None."""
    allocated, first = set(), None
    for m in _ALLOCATED_RX.finditer(text):
        for pct in _ALLOCATED_PCT_RX.finditer(text, m.end(), m.end() + _ALLOCATED_REACH):
            allocated.add(float(pct.group(1)))
            first = m.start() if first is None else first
    found = {}
    for name, rx in ALLOCATION_RX.items():
        stated = {float(m.group(1)) for m in rx.finditer(text)}
        own = stated - {_REG_LIMITS[name]}
        if len(own) != 1 or not own <= allocated:
            return None
        found[name] = own.pop()
    return found, first


def read_allocation(text, offsets, emit, check_allocation):
    """QIB / NII / retail portions of the Net Offer. Written only as a set of three that passes the
    advert's own allocation check (the whole Net Offer, inside the Reg 6(1) or 6(2) bounds); any category missing, ambiguous or a set
    that fails the check leaves all three MISSED."""
    found, page, reason = {}, None, None
    check_name = "allocation_sums_and_qib_floor"
    for name, rx in ALLOCATION_RX.items():
        readings = [(float(m.group(1)), _page_at(offsets, m.start())) for m in rx.finditer(text)]
        value, p, r = _consensus(readings)
        if r is not None:
            reason = reason or "%s_%s" % (name, r)
            continue
        found[name] = value
        page = page if page is not None else p
    if reason is None:
        passed, detail = check_allocation(found["qib_pct"], found["nii_pct"], found["retail_pct"])
        if not passed:
            reason = "allocation_check_failed: %s" % detail
        elif abs(found["qib_pct"] + found["nii_pct"] + found["retail_pct"] - 100) > 0.5:
            # The three portions are the whole Net Offer; a set that does not add to 100 is a
            # mis-read (a sentence about another portion), never a value.
            reason = "allocation_not_whole_net_offer: sum %s" % (
                found["qib_pct"] + found["nii_pct"] + found["retail_pct"])
    if reason is not None:
        other = _split_allocated(text)
        if other and check_allocation(*(other[0][n] for n in ALLOCATION_RX))[0] \
                and abs(sum(other[0].values()) - 100) <= 0.5:
            found, page, reason = other[0], _page_at(offsets, other[1]), None
            # The persister holds this one while a corrigendum is on file: it can revise the split.
            check_name = "allocation_split_as_made"
    for name in ALLOCATION_RX:
        if reason is None:
            emit.put(name, found[name], page, check_name,
                     (True, "QIB %s + NII %s + Retail %s" % (
                         found["qib_pct"], found["nii_pct"], found["retail_pct"])))
        else:
            emit.null(name, reason, page)


def read_offer_terms(page_texts, emit, check_allocation):
    """Run every reader; a field another reader of this document already emitted is left alone."""
    text, offsets = _joined(page_texts)
    shadow = type(emit)(emit.source_doc)
    read_designated_exchange(text, offsets, shadow)
    read_book_building_regulation(text, offsets, shadow)
    read_upi_cutoff(text, offsets, shadow)
    read_allocation(text, offsets, shadow, check_allocation)
    read_bid_dates(text, offsets, shadow)
    for name, field in shadow.fields.items():
        if name not in emit.fields:
            emit.fields[name] = field

"""Read a prospectus's listed-peer comparison, end to end.

Item 8a. Joins the three pieces already on main - the section locator, the
header-based column mapper and the row reader - into the one call the extractor
makes.

**Why this narrows to a single page first.** `extract_filing.py` deliberately
reads only each page's TEXT and then closes the page immediately: pdfplumber
caches every page's characters and objects for the life of `pdf.pages`, and on a
400-page prospectus that pins gigabytes, under a process that runs with a hard
RLIMIT_AS ceiling (W-137). Extracting tables for every page would be a memory
regression on exactly the path that has a cap.

So the order matters and is not incidental: find the section in the cheap text
layer, then pay for table extraction on the ONE page it names. That is what the
locator is for.

**The tables come from a caller-supplied function**, not from opening the PDF
here. The extractor already owns the PDF handle and its memory discipline; a
second opener inside this module would duplicate that and could outlive it. It
also means these functions are testable without a PDF at all.
"""

import re

from peer_completeness import missing_peer_reason
from peer_table_columns import detect_header_row_count, is_divider_row, map_columns, reconstruct_headers
from peer_table_rows import parse_peer_table
from peer_text_rows import parse_peer_text_rows
from peer_table_section import contains_kpi_comparison_table, find_peer_table_section
from peer_row_groups import is_issuer_name
from peer_table_without_heading import _is_ratio_table, find_ratio_table, states_none, states_no_peers_beside_peer_pe

# The document's own cross-reference: every prospectus measured prints, on the
# same page, which company has the highest and which the lowest P/E "of the peer
# set provided below".
# `[ \t]`, never `\s`, between the parts: under re.M `\s` crosses the line end,
# so A-One Steels' EV/EBITDA summary ("Highest 18.17" / "Lowest 12.71", no
# company named) was read as a peer called "Lowest" and failed the check (#545).
_SUMMARY_LINE = re.compile(r"^[ \t]*(?:Highest|Lowest)[ \t]+[\d.,]+[ \t]+(.+?)[ \t]*$", re.M | re.I)
_TRAILING_NUMBER = re.compile(r"\s+[\d.,]+\s*$")

# Refusal reasons, kept as strings the envelope can carry so a miss says WHY.
# "not in the document" and "the wrong table was there" are different findings
# and only one of them is worth investigating.
NOT_IN_DOCUMENT = "peer_comparison_table_not_in_document"
ONLY_KPI_TABLE = "peer_comparison_table_absent_only_kpi_table_present"
NO_TABLE_ON_PAGE = "peer_comparison_section_found_but_no_table_extracted"
NO_ROWS_PARSED = "peer_comparison_table_found_but_no_peer_rows_parsed"
TABLE_EXTRACTION_FAILED = "peer_comparison_table_extraction_failed"
# The issuer SAYS it has no listed peer. A fact about the document, not a miss,
# and the detection check accepts it; an empty peer list with no reason is not.
NO_LISTED_PEERS = "peer_comparison_issuer_states_no_listed_peers"
INCOMPLETE = "peer_comparison_table_incomplete"

_NO_PEERS_STATEMENT = re.compile(
    r"(?:there\s+(?:are|is)\s+no|do(?:es)?\s+not\s+have\s+any|no)\s+"
    r"(?:comparable\s+|other\s+)?listed\s+(?:industry\s+)?(?:peers?|compan(?:y|ies)|entit(?:y|ies))",
    re.I,
)

_METRIC_NAME = re.compile(r"₹|\(%\)|\b(?:margin|ebitda|measures|total income|revenue)\b", re.I)

# How far a peer table may run past its heading's page. A-One Steels' RHP prints
# the heading at the foot of p220 and the whole table on p221 (#545).
_FOLLOW_PAGES = 2


def _first_two_words(name):
    letters = "".join(c if (c.isalpha() or c.isspace()) else " " for c in (name or ""))
    return " ".join(letters.split()[:2]).lower()


def check_against_printed_summary(peers, page_texts):
    """Verify the parsed peer list against the DOCUMENT'S OWN summary.

    Every prospectus measured names, on the same page, which company has the
    highest and which the lowest price/earnings "of the peer set provided
    below". So the document itself asserts two companies that must appear in our
    answer - an oracle nobody had to hand-write, which fails loudly if a row is
    dropped. It already caught a wrong peer count on a build card.

    Matched on the first TWO WORDS rather than the full name, because the
    documents contradict themselves: Karamtara's summary calls a peer `KP Green
    Energy Limited` while its own table calls the same company `KP Green
    Engineering Limited`. The real company is KP Green Engineering. An
    exact-match oracle would fail on a CORRECT parse, and a check that fails on
    correct output is a check somebody switches off.

    Returns ``(passed, detail)``: True / False when the document prints a
    summary, None when it prints none (not cross-checked).
    """
    whole = "\n".join(t or "" for _i, t in page_texts)
    named = _SUMMARY_LINE.findall(whole)
    wanted = []
    for candidate in named:
        trimmed = _first_two_words(_TRAILING_NUMBER.sub("", candidate))
        if trimmed:
            wanted.append(trimmed)

    if not wanted:
        # No summary in the document, so there is nothing to cross-check
        # against. `None` is the third state - NOT CROSS-CHECKED - and never a
        # pass: "we could not check" and "we checked and it was right" are
        # different facts, and collapsing them is how an unverified value
        # acquires a clean mark (#545 round 2). The caller keeps the list under
        # the check that did run (the rows parsed from the located section) and
        # records this state beside it. Measured 2026-09-26: 0 of 4 real
        # prospectuses print the summary (A-One Steels RHP + DRHP, German Green
        # Steel RHP, Green Asia Impex RHP).
        return None, "not_cross_checked: document prints no highest/lowest P/E summary naming a peer"

    have = set()
    for peer in peers:
        have.add(_first_two_words(peer.get("name")))

    missing = [w for w in wanted if w not in have]
    if missing:
        return False, "summary names %s, absent from the parsed peers" % ", ".join(missing)
    return True, "summary's highest/lowest companies are both in the parsed peer set"


def find_peer_section_pages(page_texts):
    """Return the 0-based indexes of every page carrying a peer heading.

    `page_texts` is the extractor's own list of ``(index, text)`` pairs. More
    than one page can carry it: a cross-reference elsewhere in the document
    wraps so that the quoted heading starts a line (Paras Healthcare p62).
    """
    return [i for i, text in page_texts if find_peer_table_section((text or "").split("\n"))[0] is not None]


def find_peer_section_page(page_texts):
    """The first of `find_peer_section_pages`, or None."""
    return next(iter(find_peer_section_pages(page_texts)), None)


def _looks_like_a_header(table):
    """A ruled table that is only the peer table's header: it names the company
    column and at least three figures, and holds no company row."""
    rows = detect_header_row_count(table)
    columns = map_columns(reconstruct_headers(table, len(table)))
    return rows == len(table) and "name" in columns and len(columns) > 3


def _column_titles(table):
    """The header texts that are not blank, spacing removed."""
    return tuple(t for t in _header_key(table, detect_header_row_count(table)) if t)


def _peers_continued(table, next_tables, issuer_name):
    """Peers from a following-page table that repeats the header but is laid
    out on a different column grid (Paras Healthcare pp.150-151)."""
    titles = _column_titles(table)
    for other in next_tables:
        if other and len(other[0]) != len(table[0]) and len(titles) > 3 and _column_titles(other) == titles:
            h = detect_header_row_count(other)
            divider = ["Listed Peers"] + [""] * (len(other[0]) - 1)
            peers = parse_peer_table(other[:h] + [divider] + other[h:], issuer_name)["peers"]
            return [p for p in peers if not _METRIC_NAME.search(p["name"])]
    return []


def _looks_like_the_peer_table(table, issuer_name=None):
    """Pick the peer table out of a page that holds several.

    Never by index: it is table 1 of 2 on one issuer and 1 of 11 on another. A
    table qualifies when the row reader can actually get peers out of it, which
    is a stronger test than any header heuristic - it means the columns mapped
    AND a divider was found AND rows followed it.
    """
    try:
        parsed = parse_peer_table(table, issuer_name)
    except Exception:
        return None
    return parsed if _is_company_list(parsed["peers"]) else None


def _is_company_list(peers):
    """False for no rows, or a metric label read as a company (Ecofuel's KPI table)."""
    return bool(peers) and not any(_METRIC_NAME.search(p["name"]) for p in peers)


# Item 46 (OD-165): a footnote reference glued to a cell - "BSE Limited(1)",
# "54.28(2)", "45.00%(4)" (NSE RHP p138). It is never part of a name or figure;
# left on a figure the persister cannot parse it and stores null. Only a 1-2 digit
# bracket glued to a preceding character is a reference: a whole-cell "(4.20)" or
# "(2)" is a bracketed negative and is left alone.
_FOOTNOTE_REF = re.compile(r"(?<=[\w%.)])\(\d{1,2}\)$")
# A reference after a space ("Infosys Limited (1)") is stripped only from a NAME that has letters,
# so a numeric cell "(2)" or "12 (3)" stays as is.
_SPACED_FOOTNOTE_REF = re.compile(r"(?<=[A-Za-z.)])\s+\(\d{1,2}\)$")


# "₹ 369.45" (Jayesh): the unit is the column's, not part of the figure.
_RUPEE_PREFIX = re.compile(r"^₹\s*")


# Marks after a name ("Ltd**", "Limited#") and the two line-wrap splits of a narrow name column.
_NAME_MARKS = re.compile(r"(?<=[\w.)])\s*[*#^@$]+$")
_SPLIT_PLURAL = re.compile(r"\b([A-Za-z]{4,}) s\b")
_SPLIT_HYPHEN = re.compile(r"(?<=\w)- (?=\w)")


def drop_footnote_refs(record):
    """`record` with each string cell's trailing glued footnote reference removed, and the name cleaned."""
    out = {}
    for key, value in record.items():
        if isinstance(value, str):
            value = _SPACED_FOOTNOTE_REF.sub("", _FOOTNOTE_REF.sub("", value.strip()))
        if key == "name" and value:
            value = _SPLIT_HYPHEN.sub("-", _SPLIT_PLURAL.sub(r"\1s", _NAME_MARKS.sub("", value)))
        if key != "name" and isinstance(value, str):
            value = _RUPEE_PREFIX.sub("", value)
        out[key] = value
    return out


def _header_key(table, rows):
    """Each column's text in the first `rows` rows, with the line wrapping removed."""
    cells = ("".join(str(row[i] or "") for row in table[:rows]) for i in range(len(table[0])))
    return tuple("".join(c.split()).lower() for c in cells)


_COMPANY_WORD = re.compile(r"\b(?:limited|ltd)\b", re.I)
_COMPANY_END = re.compile(r"\b(?:limited|ltd\.?)\s*(?:\(\d{1,2}\)|[*#^@$])*\s*$", re.I)


_FIGURE = re.compile(r"^\(?-?[\d,]+(?:\.\d+)?\)?%?$")


def _regridded_rows(table, other):
    """`other`, continued company rows printed without the header's blank filler columns, spread back
    onto `table`'s columns (Harit RHP pp.147-148); [] when it is not that."""
    last = next((row for row in reversed(table) if _COMPANY_WORD.search(" ".join((row[0] or "").split()))), None)
    if last is None or not other or len(other[0]) >= len(table[0]):
        return []
    filled = [i for i, c in enumerate(last) if (c or "").strip()]
    if len(filled) != len(other[0]):
        return []
    rows = []
    for row in other:
        cells = [" ".join((c or "").split()) for c in row]
        if not _COMPANY_WORD.search(cells[0]) or not all(_FIGURE.match(c) for c in cells[1:]):
            return []
        spread = [""] * len(table[0])
        for i, cell in zip(filled, row):
            spread[i] = cell
        rows.append(spread)
    return rows


def _headerless_rows(table, other):
    """`other` when it is `table`'s peer rows continued with no header.

    HD Fire prospectus pp.127-128: the first page ends at the `Listed peers`
    divider and the next opens with the company rows. Taken only when `other`
    has the same columns and every row in it is a company's.
    """
    if not other or len(other[0]) != len(table[0]) or detect_header_row_count(other) != 0:
        return False
    for row in other:
        first = next((c for c in row if (c or "").strip()), None)
        if first is None or not (is_divider_row(row) or _COMPANY_END.search(" ".join(first.split()))):
            return False
    return True


def _with_continuation(table, next_tables, ends_page=False):
    """`table` with the rows of a following-page table that repeats its header.

    A peer table that runs over the page break is two tables to pdfplumber, the
    second with the same header and no divider (Oswal Cables RHP pp.146-147).
    Read alone, the first half is a smaller peer set and the second is lost.
    """
    rows = detect_header_row_count(table)
    key = _header_key(table, rows)
    if ends_page and next_tables:
        if _headerless_rows(table, next_tables[0]):
            return table + next_tables[0]
        regridded = _regridded_rows(table, next_tables[0])
        if regridded:
            return table + regridded
    for other in next_tables:
        if other and len(other) > rows and len(other[0]) == len(table[0]) and _header_key(other, rows) == key:
            return table + other[rows:]
    return table


def extract_peer_companies(page_texts, tables_for_page, issuer_name=None):
    """Return ``(result, reason)``.

    On success `result` is ``{"page": index, "issuer": record, "peers": [...],
    "columns": {...}}`` and `reason` is None. On a miss `result` is None and
    `reason` names WHICH miss it was.

    `tables_for_page(index)` returns that page's tables as lists of rows of
    cells. The caller owns the PDF and its memory discipline. `issuer_name` is
    the offer document's own company name, used only to recognise the issuer's
    row in a table printed with no divider (`peer_row_groups.py`).
    """
    pages = find_peer_section_pages(page_texts)
    by_index = dict(page_texts)
    failures = []

    def read_tables(index, _raw=tables_for_page):
        try:
            return _raw(index)
        except Exception as err:
            failures.append(err)
            raise

    def stated_none(at):
        """"States no listed peers" may delete stored rows, so it needs every table read to have worked
        and no table on those pages naming another company beside a P/E."""
        for index in at:
            try:
                tables = read_tables(index) or []
            except Exception:  # noqa: BLE001 - recorded in `failures`
                continue
            if any(_names_another_company(t, issuer_name) for t in tables):
                return None, NO_ROWS_PARSED
        if failures:
            return None, "%s: %s" % (TABLE_EXTRACTION_FAILED, failures[0])
        return None, NO_LISTED_PEERS

    tables_for_page = read_tables
    if not pages:
        found = find_ratio_table(page_texts, tables_for_page, issuer_name)
        if found is not None:
            return _complete(found, by_index)
        none_at = states_no_peers_beside_peer_pe(page_texts, _NO_PEERS_STATEMENT)
        if none_at:
            return stated_none(none_at)
        # Distinguish "no such table" from "the lookalike was there". A document
        # that prints only the KPI comparison is a different finding from one
        # that prints neither, and the second is the one worth chasing.
        for _index, text in page_texts:
            if contains_kpi_comparison_table((text or "").split("\n")):
                return None, ONLY_KPI_TABLE
        return None, NOT_IN_DOCUMENT

    misses = []
    for page in pages:
        result, reason = _read_section(page, by_index, tables_for_page, issuer_name)
        if result is not None:
            return _complete(dict(result, page_of_heading=page), by_index)
        if reason.startswith(TABLE_EXTRACTION_FAILED):
            return result, reason
        misses.append(reason)
    if NO_LISTED_PEERS in misses:
        return stated_none([p for page in pages for p in range(page, page + _FOLLOW_PAGES + 1) if p in by_index])
    found = find_ratio_table(page_texts, tables_for_page, issuer_name)
    if found is not None:
        return _complete(found, by_index)
    return None, misses[0]


def _names(result):
    """First two words a company: one filing prints "Ltd" and "Limited" for the same peer."""
    return {_first_two_words(p["name"]) for p in result["peers"]}


def _first_of_each(peers):
    """One row a company: a "(Standalone)" block then a "(Consolidated)" one repeats every name."""
    seen = {}
    for peer in peers:
        seen.setdefault(" ".join(peer["name"].split()).lower(), peer)
    return list(seen.values())


def _names_another_company(table, issuer_name):
    """A table with a P/E column and a company row that is not the issuer's own: peers we failed to read."""
    if not table or not {"name", "pe"} <= set(map_columns(reconstruct_headers(table, detect_header_row_count(table)))):
        return False
    names = [" ".join(next((c for c in row if (c or "").strip()), "").split()) for row in table]
    others = [n for n in names if _COMPANY_END.search(n) and not is_issuer_name(n, issuer_name)]
    return len(others) > (0 if issuer_name else 1)


def _complete(result, by_index):
    """``(result, None)``, or a miss when the document's own P/E extremes show a peer is missing."""
    page = result.pop("page_of_heading", result["page"])
    near = [by_index[p] for p in range(page - 1, page + _FOLLOW_PAGES + 1) if p in by_index]
    result["peers"] = _first_of_each(result["peers"])
    missing = missing_peer_reason(result["peers"], near)
    if missing:
        return None, "%s: %s" % (INCOMPLETE, missing)
    return result, None


def _read_section(page, by_index, tables_for_page, issuer_name):
    """``(result, reason)`` for the peer section whose heading is on `page`."""
    span = [p for p in range(page, page + _FOLLOW_PAGES + 1) if p in by_index]
    lines = []
    for p in span:
        lines.extend((by_index[p] or "").split("\n"))
    _heading, body = find_peer_table_section(lines)
    body_text = " ".join(" ".join(body).split())
    # The "no listed peers" statement is read only AFTER parsing, as the reason
    # for an empty result. A section can say "there are no listed companies
    # engaged exclusively in our business; however, the following listed
    # peers..." and then print them - checking the sentence first threw those
    # rows away (#545 round 2).
    states_no_peers = states_none(body_text, _NO_PEERS_STATEMENT)

    any_table = False
    # A table with peers but no issuer row may be the tail of a table split over the page (Krishna
    # Buildspace prints standalone then consolidated): a later table with the issuer's own row wins.
    without_issuer = None
    for p in span:
        try:
            tables = tables_for_page(p) or []
        except Exception as err:  # noqa: BLE001 - deliberately broad, see below
            # A peer table is ONE field among many in a prospectus. If table
            # extraction falls over - a malformed page, a memory refusal, a
            # pdfplumber edge - the document must still yield everything else it
            # has. So the failure is REPORTED with its cause rather than thrown,
            # and the cause is carried so the reason is auditable instead of just
            # "no peers" (signal-ownership R6).
            return None, "%s: %s" % (TABLE_EXTRACTION_FAILED, err)
        any_table = any_table or bool(tables)
        for position, table in enumerate(tables):
            whole = table
            if p + 1 in span and table and len(table[0]) > 3:
                try:
                    # Small cell fragments after the table do not stop it from ending the page.
                    ends_page = not any(t and len(t[0]) == len(table[0]) for t in tables[position + 1:])
                    whole = _with_continuation(table, tables_for_page(p + 1) or [], ends_page)
                except Exception as err:  # noqa: BLE001 - as above
                    return None, "%s: %s" % (TABLE_EXTRACTION_FAILED, err)
            parsed = _looks_like_the_peer_table(whole, issuer_name)
            if parsed is None and whole is not table:
                parsed = _looks_like_the_peer_table(table, issuer_name)
            if parsed is not None:
                if p + 1 in by_index:
                    try:
                        parsed["peers"] += _peers_continued(table, tables_for_page(p + 1) or [], issuer_name)
                    except Exception as err:  # noqa: BLE001 - as above
                        return None, "%s: %s" % (TABLE_EXTRACTION_FAILED, err)
                result = {
                    "page": p,
                    "issuer": parsed["issuer"] and drop_footnote_refs(parsed["issuer"]),
                    "peers": [drop_footnote_refs(peer) for peer in parsed["peers"]],
                    "columns": parsed["columns"],
                }
                if result["issuer"] is not None:
                    # A later table only replaces an earlier list when it is itself an accounting-ratio
                    # table and keeps every company that list named; a KPI table does neither.
                    if without_issuer is None or (
                        _is_ratio_table(result["columns"]) and _names(without_issuer) <= _names(result)
                    ):
                        return result, None
                    continue
                without_issuer = without_issuer or result
    if without_issuer is not None:
        return without_issuer, None

    # No table gave rows: the body may be set as plain text with no rules
    # (A-One Steels RHP p221), where pdfplumber finds the header cells only.
    header = next(
        (t for p in span for t in (tables_for_page(p) or []) if len(t[0]) > 5 and _looks_like_a_header(t)),
        None,
    ) if any_table else None
    parsed = parse_peer_text_rows(body, issuer_name, header)
    if _is_company_list(parsed["peers"]):
        return (
            {"page": page, "issuer": parsed["issuer"] and drop_footnote_refs(parsed["issuer"]),
             "peers": [drop_footnote_refs(peer) for peer in parsed["peers"]], "columns": {}},
            None,
        )

    if states_no_peers:
        return None, NO_LISTED_PEERS
    if not any_table:
        # The section's heading is in the text but no table was extracted from
        # its page(s), and its text holds no company rows either. Measured on
        # Glasswall: neither pdfplumber strategy detects its peer table, and the
        # rotated issuer needs a different path entirely.
        return None, NO_TABLE_ON_PAGE
    return None, NO_ROWS_PARSED

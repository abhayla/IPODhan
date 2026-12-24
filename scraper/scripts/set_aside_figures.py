"""Figures the statement reader refused to read: another company's table, or a standalone statement in a
document that also reports consolidated (row E-stored-standalone-figures-stay).

The persister uses them to prove that a STORED figure which disagrees with the new reading is one of these,
and so not the group's. A figure also printed where the group's figures are read proves nothing and is left out.
"""
import re

from extract_financials_pdf import (
    _normalize_numbers, _parse_pnl_page, _statement_bases, _without_standalone_statements, money_values)
from other_company_tables import _NAME, _is_own, _key, _suffix_kind, issuer_names, without_other_companies

# Keys are financial_statements columns.
_LABELS = (
    ("revenue", re.compile(r"revenue\s+from\s+operations", re.I)),
    ("totalIncome", re.compile(r"total\s+(?:income|revenue)\b", re.I)),
    ("pat", re.compile(r"profit[^\d]{0,30}(?:after\s+tax|for\s+the\s+(?:year|period))|profit\s+after\s+tax|\bPAT\b", re.I)),
    ("netWorth", re.compile(r"net\s*worth", re.I)),
    ("ebitda", re.compile(r"^\W*EBITDA\b(?!\s*margin)", re.I)),
    ("epsBasic", re.compile(r"^\W*(?:-\s*)?basic\b|basic\s+(?:earnings|eps)", re.I)),
    ("epsDiluted", re.compile(r"^\W*(?:-\s*)?diluted\b|diluted\s+(?:earnings|eps)", re.I)),
)


# Rows that carry the "net worth" words but are never the group's net worth: a return on it (Nityas had
# 122.44 per cent stored as 122.44 million), and the standalone accounts' total equity (Glass Wall).
_NOT_THE_GROUP_S_NET_WORTH = re.compile(
    r"return\s+on\s+(?:average\s+)?net\s*worth|total\s+equity\s+as\s+per\s+(?:the\s+)?audited\s+standalone", re.I)


_DECIMALS = re.compile(r"-?\d[\d,]*\.\d+")


def _never_net_worth(line):
    found = _NOT_THE_GROUP_S_NET_WORTH.search(line)
    # Decimals only: a footnote mark "(3)" or a year on the row is not one of its figures.
    return [float(n.replace(",", "")) for n in _DECIMALS.findall(_normalize_numbers(line[found.end():]))] if found else []


def _labelled(line):
    if _NOT_THE_GROUP_S_NET_WORTH.search(line):
        return
    for column, label in _LABELS:
        found = label.search(line)
        if found:
            yield column, money_values(line[found.end():])


# "Statement of Profit and Loss ... of Augmont Goldtech Private Limited considered for ...": a subsidiary's
# statement inside the consolidated notes, under no subsidiary heading.
_STATEMENT_OF = re.compile(r"statement\s+of\s+(?:restated\s+)?profit\s*(?:and|&)\s*loss\b.*?\bof\s+(.+)", re.I)
_HEAD_LINES = 8


def _another_company_s_statement(text, own):
    for line in (text or "").split("\n")[:_HEAD_LINES]:
        titled = _STATEMENT_OF.search(line)
        name = titled and _NAME.search(titled.group(1))
        if name and own and not _is_own(_key(name.group(1)), _suffix_kind(name.group(2)), own):
            return True
    return False


def set_aside_figures(page_texts, metric_pages=None):
    """{column: [numbers]} printed only on set-aside lines, in the document's own units."""
    kept = dict(_without_standalone_statements(without_other_companies(page_texts)))
    read_from = set((metric_pages or {}).values())
    own = issuer_names(page_texts)
    aside, group = {}, {}
    for page, text in page_texts:
        lines = (text or "").split("\n")
        kept_lines = (kept.get(page) or "").split("\n")
        # A consolidated NOTE repeats each subsidiary's own figures, so only a statement itself counts.
        is_group_page = page in read_from or (
            "consolidated" in _statement_bases(text) and _parse_pnl_page(text) is not None)
        theirs = page not in read_from and _another_company_s_statement(text, own)
        for at, line in enumerate(lines):
            never = _never_net_worth(line)
            if never:
                aside.setdefault("netWorth", set()).update(never)
            emptied = theirs or at >= len(kept_lines) or not kept_lines[at]
            if not emptied and not is_group_page:
                continue
            for column, values in _labelled(line):
                (aside if emptied else group).setdefault(column, set()).update(values)
    out = {column: sorted(values - group.get(column, set())) for column, values in aside.items()}
    return {column: values for column, values in out.items() if values}

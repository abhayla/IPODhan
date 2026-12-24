"""The accounting-ratio peer table where the document words no "comparison with listed peers" heading.

The table itself is the proof, so the test is strict: it maps a name column, a P/E column, an EPS column
and NAV or RoNW, and it carries the issuer's own row under its own name or under "Issuer Company". A KPI table prints companies as
columns and maps none of these.
"""

import re

from peer_row_groups import is_issuer_name
from peer_table_columns import EPS_BASIC, EPS_COMBINED, EPS_DILUTED, NAV, PE, PE_BASIC, PE_DILUTED, RONW_PCT
from peer_table_rows import parse_peer_table

_PEER = re.compile(r"peer", re.I)
_PE = re.compile(r"P\s*/\s*E\b|price\s*/?\s*earning", re.I)
_RETURN = re.compile(r"Ro\s*N\s*W|return\s+on\s+net\s+worth|\bNAV\b|net\s+asset\s+value", re.I)
# What turns "no listed peers" into an introduction to some: "... however, the following listed peers".
_BUT_SOME = re.compile(
    r"\bhowever\b|\bbut\s+(?:our|the)\b|\bfollowing\b|\blisted\s+below\b|\bwe\s+have\s+(?:considered|compared|selected)\b", re.I
)
_PEER_PE = re.compile(r"industry\s+peer\s+group\s+P\s*/\s*E", re.I)
# The chapter is short; a longer list of candidate pages means the words are everywhere.
_MAX_PAGES = 12


def _is_ratio_table(columns):
    return (
        bool({PE, PE_BASIC, PE_DILUTED} & set(columns))
        and bool({EPS_BASIC, EPS_DILUTED, EPS_COMBINED} & set(columns))
        and bool({NAV, RONW_PCT} & set(columns))
    )


def find_ratio_table(page_texts, tables_for_page, issuer_name):
    """``{"page", "issuer", "peers", "columns"}`` or None."""
    pages = [i for i, t in page_texts if t and _PEER.search(t) and _PE.search(t) and _RETURN.search(t)]
    known = {i for i, _t in page_texts}
    for page in pages[:_MAX_PAGES]:
        try:
            tables = tables_for_page(page) or []
        except Exception:  # noqa: BLE001 - a page that will not yield tables is a miss, not a failed document
            continue
        for position, table in enumerate(tables):
            if not table or len(table[0]) < 5:
                continue
            # The table may run over the page break, exactly as under a heading.
            from peer_companies import _peers_continued, _with_continuation  # the caller imports this module

            try:
                next_tables = (tables_for_page(page + 1) or []) if page + 1 in known else []
            except Exception:  # noqa: BLE001 - an unreadable next page leaves the list unproven
                continue
            ends_page = not any(t and len(t[0]) == len(table[0]) for t in tables[position + 1:])
            parsed = parse_peer_table(_with_continuation(table, next_tables, ends_page), issuer_name)
            parsed["peers"] = parsed["peers"] + _peers_continued(table, next_tables, issuer_name)
            issuer = parsed["issuer"]
            ours = parsed["issuer_labelled"] or (issuer_name and issuer and is_issuer_name(issuer.get("name"), issuer_name))
            if parsed["peers"] and issuer and ours and _is_ratio_table(parsed["columns"]):
                from peer_companies import drop_footnote_refs  # the caller imports this module

                return {"page": page, "issuer": drop_footnote_refs(issuer),
                        "peers": [drop_footnote_refs(p) for p in parsed["peers"]], "columns": parsed["columns"]}
    return None


def states_none(text, statement):
    """True when `text` says there is no listed peer and nowhere goes on to name some after saying so."""
    said = list(statement.finditer(text))
    return bool(said) and not any(_BUT_SOME.search(text[m.end():m.end() + 300]) for m in said)


def states_no_peers_beside_peer_pe(page_texts, statement):
    """The pages whose "Industry Peer Group P/E ratio" line is followed by the statement that there is none."""
    found = []
    for index, text in page_texts:
        flat = " ".join((text or "").split())
        for match in _PEER_PE.finditer(flat):
            after = flat[match.end():match.end() + 600]
            said = statement.search(after[:300])
            if said and states_none(after[said.start():], statement):
                found.append(index)
                break
    return found

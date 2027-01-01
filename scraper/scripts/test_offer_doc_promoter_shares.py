"""Shares held by the promoters and promoter group, from an offer document (E-field-no-program-fills).

Figures are the holding tables of the Conceptia Technologies and Oswal Cables RHPs (read 1 Jan 2027).
"""
import pytest

import extract_filing as ef


def run(monkeypatch, shares, pct, total, doc_type="RHP"):
    facts = {} if total is None else {"shares_pre_issue": {"value": total}}
    monkeypatch.setattr(ef, "read_issue_share_facts", lambda _pages: facts)
    emit = ef.Emitter("offer.pdf")
    rows = [{"holderClass": "Promoter and promoter group", "sharesPre": shares, "pctPre": pct,
             "sharesPost": None, "pctPost": None}]
    ef._emit_group_holding([], emit, doc_type, {"page": 0, "rows": rows}, None)
    return (emit.fields.get("promoter_shares_held") or {}).get("value")


@pytest.mark.parametrize("shares, pct, total", [(3836800.0, 54.5, 7040000), (175792452.0, 93.0, 189000000)])
def test_the_count_beside_the_percentage_is_emitted(monkeypatch, shares, pct, total):
    assert run(monkeypatch, shares, pct, total) == int(shares)


@pytest.mark.parametrize("shares, pct, total", [
    (None, 54.5, 7040000),        # no count printed
    (3836800.0, 54.5, None),      # nothing to prove it against
    (383680.0, 54.5, 7040000),    # a lost digit: the count does not make that percentage
    (545.0, 54.5, 1000),          # below any real promoter holding
    (0.0, 0.0, 7040000),
])
def test_an_unproven_count_is_not_emitted(monkeypatch, shares, pct, total):
    assert run(monkeypatch, shares, pct, total) is None

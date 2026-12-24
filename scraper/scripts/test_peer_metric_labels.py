"""Ecofuel Systems India: its KPI table's labels were read as ten listed peers."""

import peer_companies as pc

HEADING = "Comparison of Accounting Ratios with listed industry peers"
HEAD = ["Name of the Company", "Face Value", "EPS Basic", "NAV per share", "P/E Ratio", "RONW (%)"]


def read(*names):
    table = [HEAD, ["Peer Group"] + [""] * 5] + [[n, "10", "1.00", "20.00", "15.00", "12.00"] for n in names]
    return pc.extract_peer_companies([(0, HEADING)], lambda index: [table] if index == 0 else [])


def test_metric_labels_are_never_peers():
    found, reason = read("Total Income (₹ in Lakh)", "PAT Margin (%)")
    assert found is None and reason


def test_companies_are_still_read():
    found, reason = read("Route Mobile Limited")
    assert reason is None and [p["name"] for p in found["peers"]] == ["Route Mobile Limited"]

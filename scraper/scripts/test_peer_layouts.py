"""Peer table layouts read on 24 Dec 2026 (names and figures as the filings print them)."""

import peer_companies as pc
from peer_table_rows import parse_peer_table

HEAD = ["Name of Company", "CMP (Rs)", "Face Value", "EPS Basic", "NAV per share", "P/E Ratio", "RONW (%)"]
PEER = ["Route Mobile Limited", "413.10", "10.00", "21.39", "210.33", "19.31", "10.17%"]
ISSUER = ["Meta Tech Ventures Limited^", "77.00", "10.00", "6.64", "17.31", "11.60", "38.34%"]


def divider(text):
    return [text] + [""] * 6


def pages(table, text="Comparison of KPIs\nPeer group P/E RoNW NAV"):
    return [(0, text)], lambda index: [table] if index == 0 else []


def test_issuer_company_printed_under_the_peers_needs_no_cover_name():
    table = [HEAD, divider("Peer Group#"), PEER, divider("Issuer Company"), ISSUER]
    found, reason = pc.extract_peer_companies(*pages(table))
    assert reason is None
    assert [(p["name"], p["pe"]) for p in found["peers"]] == [("Route Mobile Limited", "19.31")]


def test_a_table_without_heading_that_does_not_name_the_issuer_is_not_taken():
    table = [HEAD, divider("Peer Group#"), PEER]
    assert pc.extract_peer_companies(*pages(table))[0] is None
    assert pc.extract_peer_companies(*pages(table), issuer_name="Other Limited")[0] is None


def test_divider_wordings_printed_by_filings():
    for text in ("Industry Peers:", "Peer-Group+", "PEER GROUP#", "Listed peers(2)", "Listed peer* (Consolidated basis)", "Peers"):
        parsed = parse_peer_table([HEAD, ISSUER, divider(text), PEER])
        assert [p["name"] for p in parsed["peers"]] == ["Route Mobile Limited"], text


def test_metric_labels_are_never_peer_names():
    assert not pc._is_company_list([{"name": "EBITDA Margin (%)"}])
    assert pc._is_company_list([{"name": "Route Mobile Limited"}])


def test_rows_continued_without_the_filler_columns_are_spread_back():
    table = [["Name", "", "EPS", "P/E"], ["Orbit Exports Limited", "", "12.29", "21.11"]]
    assert pc._regridded_rows(table, [["Himatsingka Seide Ltd. (India)", "4.93", "13.46"]]) == [
        ["Himatsingka Seide Ltd. (India)", "", "4.93", "13.46"]
    ]
    assert pc._regridded_rows(table, [["Notes to the table", "1", "2"]]) == []


def test_the_rupee_sign_is_not_part_of_a_figure():
    assert pc.drop_footnote_refs({"name": "SJ Logistics India Ltd", "closing_price": "₹ 369.45"})["closing_price"] == "369.45"
